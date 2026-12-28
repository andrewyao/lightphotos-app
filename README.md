# lightphotos.app

## Feedback

`/feedback` posts to `/api/feedback`, which hands the message to the
`lightphotos-feedback` Worker in `workers/feedback/`. It stores the message in
D1 and the recording in R2, transcribes it with Workers AI and emails it.

- Test: `node --test tests/*.test.mjs`
- Run locally: put `FEEDBACK_TO="you@example.com"` in `workers/feedback/.dev.vars`,
  run `npx wrangler d1 migrations apply lightphotos_feedback --local` and
  `npx wrangler dev` there, then `npx wrangler pages dev dist` here. Emails are
  written to files; transcription uses the real account.
- Deploy: `npx wrangler deploy` in `workers/feedback/`. The site's own deploy
  doesn't include it.
