# ventilii-graph

Portfolio: interactive career map, live at [ventilii.dev](https://ventilii.dev),
plus an AI version of it at [/ask](https://ventilii.dev/ask/).

Prerendered SvelteKit (`adapter-static`): every route is built to its own HTML
file, served by nginx on [Fly.io](https://fly.io). The only server code is the
small API behind `/ask`, in `server/`.

## Commands

| Command             | Action                                    |
| ------------------- | ----------------------------------------- |
| `npm run dev`       | Start dev server (proxies `/api` to 8787) |
| `npm run dev:api`   | Start the AI API on 8787 (reads `.env`)   |
| `npm run build`     | Production build to `build/`              |
| `npm run build:api` | Bundle the AI API to `build-api/`         |
| `npm run preview`   | Preview the production build              |
| `npm run check`     | Type-check the site and the API           |
| `npm test`          | Unit tests of the cost guards and search  |
| `npm run quality`   | Format, then lint                         |

Content lives in `src/lib/services/portfolio.services.ts`. Projects carry their
`dates` and `status` (live, in private use, prototype, archived) wherever the
repository history shows them, so a weeks-old experiment is never read as a
product; older entries without that evidence leave them unset rather than guess,
and the AI sees them as "not recorded". `limits` lists known gaps.

## The AI version (`/ask`)

A page where a visitor asks about Antonio, pastes a job posting for a fit check
(matches, gaps, interview questions), or gets a short tailored slide deck.

- `server/knowledge.ts` renders the same portfolio data as plain text for the
  model, so the AI can never drift from the site. Every item carries its map id.
- `server/modes.ts` holds the system prompt (honesty rules + the portfolio,
  prompt-cached), one JSON schema per mode (structured outputs), and a clean-up
  pass that drops any evidence id the portfolio does not contain.
- `server/index.ts` is a dependency-free `node:http` server: input limits,
  per-IP and daily caps, an answer cache (`server/cache.ts`; cached answers
  are free), and `GET /api/ai/health` so the page can show an offline note.
- In the image, esbuild bundles it to one file and `docker/start.sh` runs
  it next to nginx, which proxies `/api/`.

Locally it needs `ANTHROPIC_API_KEY` in a `.env`. On Fly it holds no key: it
uses Workload Identity Federation (`server/fly-oidc.ts`). The machine mints a
short-lived OIDC token and the SDK exchanges it for a Claude access token.
Fly's agent socket (`/.fly/api`) is the whole Machines API, so the API never
touches it: `server/oidc-helper.ts`, a root process that only mints tokens for
Anthropic's audience, answers on `/run/oidc/oidc.sock`, open to the API's own
`api` user and not to nginx (`docker/start.sh`). The token says:

```
iss  https://oidc.fly.io/<fly-org>
sub  <fly-org>:ventilii-graph:<machine>
aud  https://api.anthropic.com
```

One-time setup in the Claude Console (Settings → Workload identity → Connect
workload → Custom OIDC): issuer `https://oidc.fly.io/<fly-org>`, subject prefix
`<fly-org>:ventilii-graph:*`, audience `https://api.anthropic.com`, the
workspace that carries the spend limit, scope `workspace:developer` (the lowest
the Console offers; the other is `org:admin`), token lifetime 1 hour. Then the
four public ids on the app:

```sh
fly secrets set -a ventilii-graph \
  ANTHROPIC_FEDERATION_RULE_ID=fdrl_... ANTHROPIC_ORGANIZATION_ID=... \
  ANTHROPIC_SERVICE_ACCOUNT_ID=svac_... ANTHROPIC_WORKSPACE_ID=wrkspc_...
```

`GET /api/ai/health` reports `"auth":"federation"` once they are in; a key, if
set, always wins. Without either the site works and `/ask` says it is offline.
Facts that sharpen the AI's answers but should not live in this public repo
(career details, internal figures) go in the `AI_PRIVATE_NOTES` secret, one
`- ` line each; the server appends them to the known limits.
Tuning via env: `AI_MODEL` (default `claude-opus-5`), `AI_EFFORT` (`medium`; `low` or `high`),
`AI_DAILY_BUDGET_USD` (5, measured from real token usage: the hard ceiling,
since per-IP limits can be dodged by rotating addresses), `AI_DAILY_LIMIT`
(300 requests), `AI_PER_IP_PER_10_MIN` (6), `AI_PER_IP_PER_DAY` (25), and
`AI_PRICE_IN_PER_MTOK` / `AI_PRICE_OUT_PER_MTOK` (the configured model's prices; Opus 5.5, Opus 5 and Opus 4.8 are built in, so set them for another model or to correct a listed one).
Each of these numbers must be a finite number above zero; any other value is
logged as `config_invalid` and the default is used instead.
Each mode also caps its output tokens, so a prompt that talks the model into a
long translation or essay is cut off early.
Every output opens with a `scope` field: when the model judges a request
off-topic (a book summary, a translation, code) or an attempt to change its
rules, it fills only that and a few-word paraphrase, and `/ask` shows a fixed,
localized note that quotes the paraphrase, names the attack and links the
challenge rules and hall of fame at `/ask/#protection` (entries live in
`HALL_OF_FAME`, `src/lib/utils/ask-copy.utils.ts`). Each freshly generated
verdict is a strike against the visitor's address (cached ones are free and
not counted), and so is a refused or truncated generation, which is billed
like any other; at `AI_GUARD_STRIKES_PER_DAY` (2) the address gets no more
generations until midnight UTC, and an address runs one generation at a time
so parallel requests cannot outrun the count. As a second line for
`AI_PRIVATE_NOTES`, an answer that repeats eight consecutive words of a note
(runs also in the public portfolio excepted) is withheld and treated as a
manipulation, and the guard's paraphrase is quoted only when every number and
every notes-only word in it also appears in what the visitor wrote.
Paraphrases inside answers are not caught, so keep the notes to facts you
could live with seeing published.
`static/.well-known/security.txt` points reports at the same page; renew its
`Expires` before 2027-11-01.

## Visit page analytics

Each visit page (`/for/<slug>/`) posts its own events to `POST /api/visit`:
`open` on load, `click` with the link followed, `leave` with the seconds the
page was in view. Nothing is shown to the reader, and nothing identifies
them: no IP, no user agent, no cookie, only a random id per browser tab. The
API appends one JSON line per event to `/data/visits.jsonl` on the
`ventilii_data` volume (`fly.toml`), at most `VISIT_EVENTS_PER_DAY` (default 2000) a day; `VISIT_LOG_FILE` moves the file. Each event is also logged as
`{"event":"visit",...}`, so a live visit shows in `fly logs`.

Create the volume once, before the first deploy that mounts it:

```bash
fly volumes create ventilii_data --region fra --size 1 -a ventilii-graph
```

Read the log:

```bash
fly ssh console -a ventilii-graph -C "cat /data/visits.jsonl"
```

## Deployment

`release-please` owns versions and tags: when its release PR merges it cuts a
`vX.Y.Z` tag, and that tag push runs `.github/workflows/deploy.yml`, which
builds `Dockerfile` on Fly's remote builder and ships it. Nothing deploys off
`main` directly, and versions are never hand-bumped.

Checks build the image and probe the served routes on every PR
(`.github/workflows/checks.yml`), so a broken `Dockerfile` or `nginx.conf` fails
before a tag exists.

### First-time setup

```bash
fly launch --no-deploy   # or `fly apps create ventilii-graph`
fly tokens create deploy # -> repo secret FLY_API_TOKEN
```

Then add the custom domain and point DNS at the app with the records Fly prints:

```bash
fly certs add ventilii.dev
fly certs add www.ventilii.dev
```

The canonical origin is `SITE_ORIGIN` in `src/lib/utils/seo.utils.ts`, which the
prerendered `/sitemap.xml` also reads; keep `static/robots.txt` in sync with it.

## Local image

```bash
docker build -t ventilii-graph . && docker run --rm -p 8080:8080 ventilii-graph
```
