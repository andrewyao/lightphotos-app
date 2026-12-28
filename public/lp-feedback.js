// The feedback page: record or type, then send to /api/feedback. Nothing leaves
// the browser before Send, and the microphone is asked for only on Record.
(function () {
  var ENDPOINT = "/api/feedback";
  var MAX_MS = 120000;
  var BITS_PER_SECOND = 32000; // clear speech, about half a megabyte for the longest recording

  var form = document.getElementById("lp-feedback");
  if (!form) return;
  var t = JSON.parse(form.dataset.text);
  function part(name) {
    return document.querySelector('[data-fb="' + name + '"]');
  }
  var details = readDetails();
  var recorder = null; // set while recording
  var asking = false; // waiting for the permission prompt
  var sending = false;
  var clip = null;
  var clipUrl = "";
  var timer = 0;
  // Kept across retries, so a message that did arrive is not stored twice.
  var id = newId();

  var shown = [
    details.app || details.version ? "LightPhotos " + (details.version || details.app) : "",
    [details.os, details.arch].filter(Boolean).join(" "),
    details.gpu, details.view, details.browser, details.lang,
  ].filter(Boolean).join(", ");
  part("details").textContent = t.details.replace("{details}", shown);

  var canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  if (!canRecord) {
    part("record").disabled = true;
    part("mic-note").textContent = t.micMissing;
  }

  part("record").addEventListener("click", function () {
    if (recorder) stop();
    else start();
  });
  part("remove").addEventListener("click", function () {
    setClip(null);
    part("record").focus();
  });
  form.addEventListener("input", function () {
    id = newId();
    fail("");
  });
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    send();
  });
  part("again").addEventListener("click", function () {
    form.elements.text.value = "";
    setClip(null);
    part("done").hidden = true;
    form.hidden = false;
    part("record").focus();
  });
  window.addEventListener("beforeunload", function (event) {
    if (!form.hidden && (recorder || clip || form.elements.text.value.trim())) event.preventDefault();
  });

  function newId() {
    return crypto.randomUUID();
  }

  function readDetails() {
    var given = new URLSearchParams(location.hash.slice(1));
    var out = {};
    ["app", "version", "os", "arch", "gpu", "lang", "view"].forEach(function (key) {
      var value = given.get(key);
      if (value) out[key] = value.slice(0, 120);
    });
    if (!out.lang) out.lang = form.dataset.lang;
    var ua = navigator.userAgent;
    var match = ua.match(/(Firefox|Edg|Chrome)\/(\d+)/) || ua.match(/(Version)\/([\d.]+).*Safari/);
    var os = ua.match(/Android|iPhone|iPad|Mac OS X|Windows|Linux/);
    out.browser = [
      match && { Edg: "Edge", Version: "Safari" }[match[1]] || match && match[1],
      match && match[2],
      os && "(" + os[0] + ")",
    ].filter(Boolean).join(" ");
    return out;
  }

  function start() {
    if (asking || sending) return;
    asking = true;
    part("mic-note").textContent = "";
    fail("");
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      asking = false;
      try {
        record(stream);
      } catch (e) {
        release(stream);
        recorder = null;
        part("mic-note").textContent = t.micFailed;
      }
    }, function (e) {
      asking = false;
      part("mic-note").textContent =
        e.name === "NotAllowedError" ? t.micBlocked : e.name === "NotFoundError" ? t.micMissing : t.micFailed;
    });
  }

  function release(stream) {
    stream.getTracks().forEach(function (track) { track.stop(); });
  }

  function record(stream) {
    var type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find(function (kind) {
      return MediaRecorder.isTypeSupported(kind);
    });
    var made = new MediaRecorder(stream, type
      ? { mimeType: type, audioBitsPerSecond: BITS_PER_SECOND }
      : { audioBitsPerSecond: BITS_PER_SECOND });
    var chunks = [];
    made.ondataavailable = function (event) {
      if (event.data.size) chunks.push(event.data);
    };
    // Also runs when the microphone is unplugged, and keeps what was said.
    made.onstop = function () {
      release(stream);
      clearInterval(timer);
      recorder = null;
      setClip(chunks.length ? new Blob(chunks, { type: made.mimeType }) : null);
      if (!chunks.length) part("mic-note").textContent = t.micFailed;
      if (made.then) made.then();
    };
    setClip(null);
    made.start();
    recorder = made;
    var began = performance.now();
    var tick = function () {
      var ms = performance.now() - began;
      part("time").textContent = clock(ms) + " / " + clock(MAX_MS);
      if (ms >= MAX_MS) stop();
    };
    tick();
    timer = setInterval(tick, 250);
    draw();
  }

  function stop(then) {
    if (!recorder) return;
    recorder.then = then;
    if (recorder.state !== "inactive") recorder.stop();
  }

  function clock(ms) {
    var s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  function setClip(blob) {
    clip = blob;
    id = newId();
    if (clipUrl) URL.revokeObjectURL(clipUrl);
    clipUrl = blob ? URL.createObjectURL(blob) : "";
    if (blob) part("player").src = clipUrl;
    else part("player").removeAttribute("src");
    draw();
  }

  function draw() {
    form.classList.toggle("lp-fb-recording", !!recorder);
    part("record").hidden = !!clip;
    part("record-label").textContent = recorder ? t.stop : t.record;
    part("time").hidden = !recorder;
    part("clip").hidden = !clip;
  }

  function send() {
    if (sending) return;
    // Send during a recording means "that's all": stop, then send it.
    if (recorder) return stop(send);
    var text = form.elements.text.value.trim();
    var email = form.elements.email;
    if (!text && !clip) return fail(t.empty);
    if (!email.checkValidity()) {
      email.focus();
      return fail(t.badEmail);
    }

    var body = new FormData();
    body.set("id", id);
    body.set("text", text);
    body.set("email", email.value.trim());
    body.set("details", JSON.stringify(details));
    if (clip) body.set("audio", clip, "feedback");

    busy(true);
    fail("");
    fetch(ENDPOINT, { method: "POST", body: body }).then(function (response) {
      if (response.ok) return response.json().then(function (r) { return r.ok ? "" : t.failed; });
      return response.status === 429 ? t.busy : response.status === 413 ? t.tooLarge : t.failed;
    }).catch(function () {
      return t.failed;
    }).then(function (problem) {
      busy(false);
      if (problem) {
        part("send").textContent = t.retry;
        return fail(problem);
      }
      form.hidden = true;
      part("done").hidden = false;
      part("done").focus();
    });
  }

  function busy(on) {
    sending = on;
    // Everything holds still, so what was sent is what is on screen.
    Array.prototype.forEach.call(form.elements, function (element) {
      element.disabled = on;
    });
    part("record").disabled = on || !canRecord;
    part("send").textContent = on ? t.sending : t.send;
  }

  function fail(message) {
    part("error").textContent = message;
  }
})();
