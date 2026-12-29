// Hands feedback to the lightphotos-feedback Worker (workers/feedback/), which
// has the email binding and cron that a Pages Function cannot.
export async function onRequestPost({ request, env }) {
  return env.FEEDBACK.fetch(request);
}
