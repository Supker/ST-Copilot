# Supporter leaderboard integration

The About panel contains a native All Time / This Month leaderboard component. Its data source is `SUPPORTERS_ENDPOINT` in `src/features/feature-supporters.js`, now connected to https://copilot-supporters.copilot-supporters.workers.dev/leaderboard.json. The production loader validated the real empty ranking. It never invents donors.

The separate local service is at `../Copilot-Supporters`. Its README documents deployment, private authorization, consent, accounting, quotas and verification limits. Main Copilot GitHub repository pages and files were not changed during this task, as requested by the owner.

## Current status

- GitHub connection verified for account Supker.
- Separate private repository created at https://github.com/Supker/Copilot-Supporters. Source and test workflow uploaded; the first push-triggered workflow passed.
- Public creator URL supplied by owner: https://boosty.to/quren.
- Cloudflare CLI authenticated; credentials are encrypted with a key in Windows Credential Manager.
- Separate Worker deployed at https://copilot-supporters.copilot-supporters.workers.dev with a SQLite-backed Durable Object, private service keys and the 15-minute scheduled trigger.
- Backend implements private durable state, encrypted token rotation, historical FX, idempotent imports, complete-scan cursor guards, opt-in/out and a public USD-only schema.
- Backend unit tests use synthetic payments only. The Worker dry-run bundle validates its SQLite binding.
- Client validates schemas and response size, avoids credentialed fetches, caches last-good data, rejects stale rollbacks, paginates rendered rows and displays errors without retry loops.
- The deployed service successfully used its saved Boosty session to query the creator's donation endpoint. The actual history contains zero donations; initial synchronization published a real empty snapshot. The health endpoint reports success, and the extension loader validated the public HTTPS response. Anonymous administrative access remains protected with `401`.
- Twenty-eight backend tests and eight focused extension tests passed; the extension build passed. Full live SillyTavern UI testing and nonempty payment processing have not been performed. No fake supporters were published.
- The [automatic-listing policy post](https://boosty.to/quren/posts/be9c4e03-c4fb-4f3d-9f43-b212c115a4e0) is published. The owner clarified that all eligible donations are named by default and `!copilot-supporters private` permanently anonymizes identity while retaining amounts. There is no restoration command. The owner will manually replace the old post copy using `../Copilot-Supporters/CONSENT_POST_DRAFT.md`; no edit was saved in the browser. The live empty comment scan succeeded. Nonempty comment processing uses automated fixtures rather than live comments.
- `!copilot-supporters name Your preferred name` changes only the comment author's display name; `!copilot-supporters name reset` restores the Boosty name. Aliases accept 1–60 characters and persist independently of visibility, including after comment deletion. About links directly to the published command instructions.
- Browser sign-in and server-side authorization are both confirmed. `../Copilot-Supporters/CONNECT_ACCOUNT.md` describes the private local import helper; credentials must never be pasted into chat.
- The empty snapshot reports `listingMode: "automatic"`; only amount mapping remains pending. It asserts no unverified financial amounts. A first donation blocks import until the accounting mapping is verified; an empty source response cannot clear an existing private ledger. Opt-outs and aliases are scanned even before the first payment.
- Telegram alerts are connected to the owner's private chat with @st_copilot_leaderboard_bot. Both the token and chat id are Cloudflare Secrets; neither is in Git or a local token file. A fixed notification sent by the deployed Worker was acknowledged by Telegram. Repeated failures notify after three attempts; a first unverified donation or missing authorization notifies immediately. Duplicate alerts are throttled, failed deliveries retry, and successful synchronization sends one recovery message.
- The private bot chat also receives donation receipts and top-level comment/command notices. Receipts include available business details and explicitly distinguish unverified source amounts from verified currency/USD values. Comment notices identify the author, command and saved result; edits produce an updated notice. Private preferences remain operational while amount verification is pending. A durable, bounded outbox retries failed sends and deduplicates normal rescans without exposing event data publicly. Real donation/comment events remain untested because the live source is empty; these cases use synthetic fixtures.
- Anonymous rows retain only their USD amount, an opaque key and an anonymous flag. The UI shows Anonymous and the amount, without name, tier, avatar or rank label. A private command combines the account's named and anonymous contributions into an anonymous total in each period, preserving all amounts. Deleting the comment or changing/resetting a display name cannot undo privacy. Records with no donor id cannot be matched to a comment.
- About starts with the Delighted expression, uses a circle-and-ring emblem, and places the centered expression button at the top-right of its stage. Tool parameter buttons occupy the bottom-right of each card, with the switch at bottom-left. Refresh reloads the published ranking from the service; it does not invoke a Boosty scan.

## Before connecting production

Verify real amount currency/units/gross-vs-net and any refund field when source payment data exists; validate nonempty command-thread pagination/deletion behavior; enable the independent release verification gate; verify the first nonempty import and an independent external monitor. Real token rotation remains unverified. Telegram delivery is confirmed, but a separate monitor for outages that prevent Cloudflare execution is not configured yet. The initial zero-history import, published command post, empty comment scan, public JSON, client endpoint and Telegram connection are complete.

Expected workload is small, but Cloudflare Free has finite limits. No paid upgrade or paid resource was selected. A production cost estimate still depends on the real history size, API behavior and hosting account quotas.

## Primary sources

- https://github.com/beekamai/boosty-api (unofficial internal API; transaction currency and consent are not established by its donation model).
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule
- https://www.cbr.ru/development/SXML/
