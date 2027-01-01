// Feedback intake. A message is stored first and answered; the transcript and
// the email come after, so neither failing can lose it. The hourly cron picks
// up whatever was not emailed.

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 5000;
const MAX_EMAIL_CHARS = 254;
const MAX_DETAIL_CHARS = 120;
const MAX_ATTEMPTS = 5;
// Longer than one delivery can run, so the cron never doubles a live one.
const CLAIM_SECONDS = 15 * 60;
const KEEP_SECONDS = 180 * 86400;
const DAILY = { transcript: 200, email: 200 };
const FROM = "feedback@lightphotos.app";

// "product" is the app on andrewyao.app a message is about. LightPhotos sends none.
const DETAIL_KEYS = ["product", "app", "version", "os", "arch", "gpu", "lang", "view", "browser"];
const AUDIO_EXT = {
  "audio/wav": "wav",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

class Refused extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") return reply(405, "method");
    try {
      const id = await store(request, env);
      ctx.waitUntil(deliver(id, env).catch((e) => console.error("deliver", id, e)));
      return reply(200);
    } catch (e) {
      if (e instanceof Refused) return reply(e.status, e.message);
      console.error("store", e);
      return reply(500, "storage");
    }
  },

  async scheduled(_event, env) {
    const now = seconds();
    const { results } = await env.DB.prepare(
      `SELECT id FROM feedback
       WHERE emailed_at IS NULL AND attempts < ? AND claimed_at < ?
       ORDER BY ts LIMIT 20`
    ).bind(MAX_ATTEMPTS, now - CLAIM_SECONDS).all();
    for (const { id } of results) {
      await deliver(id, env).catch((e) => console.error("retry", id, e));
    }
    await prune(env, now);
  },
};

const seconds = () => Math.floor(Date.now() / 1000);

function reply(status, error) {
  return Response.json(error ? { error } : { ok: true }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function store(request, env) {
  // Browsers send Origin on every POST. The desktop app sends none.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) throw new Refused(403, "origin");

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await env.LIMIT.limit({ key: ip })).success) throw new Refused(429, "busy");

  const form = await readForm(request);
  const message = parse(form);

  const known = await env.DB.prepare("SELECT id FROM feedback WHERE id = ?").bind(message.id).first();
  if (known) return message.id;

  if (message.audio) {
    await env.AUDIO.put(`audio/${message.id}`, message.audio, {
      httpMetadata: { contentType: message.audioType },
    });
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO feedback (id, ts, text, email, details, audio_type)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(message.id, seconds(), message.text, message.email, message.details, message.audioType).run();
  return message.id;
}

// The body is counted as it arrives, because Content-Length can be missing.
async function readForm(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) throw new Refused(413, "too_large");
  if (!request.body) throw new Refused(400, "form");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new Refused(413, "too_large");
    chunks.push(chunk);
  }
  try {
    return await new Response(new Blob(chunks), {
      headers: { "Content-Type": request.headers.get("Content-Type") || "" },
    }).formData();
  } catch {
    throw new Refused(400, "form");
  }
}

function parse(form) {
  const field = (name) => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const id = field("id").toLowerCase();
  if (!UUID.test(id)) throw new Refused(400, "id");

  const text = field("text");
  if (text.length > MAX_TEXT_CHARS) throw new Refused(400, "text");

  const email = field("email");
  if (email && (email.length > MAX_EMAIL_CHARS || !EMAIL.test(email))) throw new Refused(400, "email");

  const file = form.get("audio");
  const audio = file && typeof file !== "string" && file.size > 0 ? file : null;
  // "audio/webm;codecs=opus" is audio/webm.
  const audioType = audio ? audio.type.split(";")[0].trim().toLowerCase() : null;
  if (audio && !Object.hasOwn(AUDIO_EXT, audioType)) throw new Refused(415, "audio");

  if (!text && !audio) throw new Refused(400, "empty");
  return { id, text: text || null, email: email || null, details: cleanDetails(field("details")), audio, audioType };
}

function cleanDetails(raw) {
  let given;
  try {
    given = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!given || typeof given !== "object") return null;
  const out = {};
  for (const key of DETAIL_KEYS) {
    const value = given[key];
    // One line each, so a value can't pass for another part of the email.
    if (typeof value === "string" && value) out[key] = value.replace(/\s+/g, " ").slice(0, MAX_DETAIL_CHARS);
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

// Counts one use against today's cap. False once the day is used up.
async function spend(env, kind) {
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare(
    `INSERT INTO usage (day, kind, n) VALUES (?, ?, 1)
     ON CONFLICT (day, kind) DO UPDATE SET n = n + 1 WHERE n < ?
     RETURNING n`
  ).bind(day, kind, DAILY[kind]).first();
  return Boolean(row);
}

async function deliver(id, env) {
  // Claiming in one statement keeps a double send, a retry and the cron from
  // emailing the same message twice.
  const now = seconds();
  const row = await env.DB.prepare(
    `UPDATE feedback SET attempts = attempts + 1, claimed_at = ?
     WHERE id = ? AND emailed_at IS NULL AND attempts < ? AND claimed_at < ?
     RETURNING *`
  ).bind(now, id, MAX_ATTEMPTS, now - CLAIM_SECONDS).first();
  if (!row) return;

  if (!(await spend(env, "email"))) {
    // Out of emails for today, which is no fault of this message: give the
    // attempt back and leave it for a later cron.
    await env.DB.prepare("UPDATE feedback SET attempts = attempts - 1 WHERE id = ?").bind(id).run();
    return;
  }

  let audio = null;
  let transcript = row.transcript;
  let note = "";
  if (row.audio_type) {
    const object = await env.AUDIO.get(`audio/${id}`);
    audio = object && (await object.arrayBuffer());
    if (!audio) {
      note = "(The recording is missing from storage.)";
    } else if (transcript === null) {
      try {
        if (await spend(env, "transcript")) {
          transcript = await transcribe(env, audio);
          await env.DB.prepare("UPDATE feedback SET transcript = ? WHERE id = ?").bind(transcript, id).run();
        } else {
          note = "(Not transcribed: today's limit is used up. The recording is attached.)";
        }
      } catch (e) {
        console.error("transcribe", id, e);
        note = "(Not transcribed: the transcription failed. The recording is attached.)";
      }
    }
  }

  await env.EMAIL.send(compose(row, transcript, note, audio, env.FEEDBACK_TO));
  await env.DB.prepare("UPDATE feedback SET emailed_at = ? WHERE id = ?").bind(seconds(), id).run();
}

async function transcribe(env, audio) {
  const result = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
    audio: base64(audio),
    // Without it, silence and noise come back as made-up words ("Thank you.").
    vad_filter: true,
  });
  return (result.text || "").trim();
}

function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  // In steps, because spreading a whole recording overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function compose(row, transcript, note, audio, to) {
  const heard = row.audio_type ? transcript || note || "(No speech was heard.)" : "";
  const given = JSON.parse(row.details || "{}");
  const details = Object.entries(given).map(([k, v]) => `${k}: ${v}`);
  const parts = [];
  if (heard) parts.push(`Said:\n${heard}`);
  if (row.text) parts.push(`Typed:\n${row.text}`);
  parts.push(`Reply to: ${row.email || "not given"}`);
  if (details.length) parts.push(details.join("\n"));
  parts.push(`Sent: ${new Date(row.ts * 1000).toISOString()}\nId: ${row.id}`);

  const gist = (row.text || transcript || "voice message").replace(/\s+/g, " ").trim();
  const message = {
    to,
    from: { email: FROM, name: `${given.product || "LightPhotos"} feedback` },
    subject: `${given.product ? `${given.product} feedback` : "Feedback"}: ${gist.length > 70 ? `${gist.slice(0, 70)}…` : gist}`,
    text: parts.join("\n\n"),
  };
  if (row.email) message.replyTo = row.email;
  if (audio) {
    message.attachments = [{
      content: audio,
      filename: `feedback.${AUDIO_EXT[row.audio_type]}`,
      type: row.audio_type,
      disposition: "attachment",
    }];
  }
  return message;
}

async function prune(env, now) {
  const cutoff = now - KEEP_SECONDS;
  const { results } = await env.DB.prepare(
    "SELECT id FROM feedback WHERE ts < ? LIMIT 500"
  ).bind(cutoff).all();
  if (results.length) {
    // Recordings first: a row that outlives its recording is found again next hour.
    await env.AUDIO.delete(results.map(({ id }) => `audio/${id}`));
    await env.DB.batch(results.map(({ id }) => env.DB.prepare("DELETE FROM feedback WHERE id = ?").bind(id)));
  }
  const day = new Date((now - 7 * 86400) * 1000).toISOString().slice(0, 10);
  await env.DB.prepare("DELETE FROM usage WHERE day < ?").bind(day).run();
}
