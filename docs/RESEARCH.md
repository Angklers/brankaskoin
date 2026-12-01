# Terminal 3 Build+Scale Agent Micro Grant — Research

Source: DoraHacks detail page + official Terminal 3 docs, read live 30 Nov 2026 ~22.48–22.51 WIB.
Detail page: https://dorahacks.io/hackathon/t3-build-scale-grant/detail
ADK docs: https://docs.terminal3.io/developers/adk/overview/what-is-adk

## Facts

- Prize: **$1,800 USD cash micro-grant pool, Top 2 builders only**. The 1st/2nd split is NOT published (page re-read twice, no amounts in header or outline — do not invent it).
- Deadline: **24 Dec 2026 22:59 WIB** (UTC+7). Submission opened 10 Nov 2026 13:00. Virtual. "24 days left" at research time.
- Field: **88 hackers**. Builds list is PRIVATE ("Private Builds list — Submissions are set private by the hackathon organizer") — zero visibility into competitors. Announcements and Q&A are empty.
- No judging/winner dates, no KYC/location rules published anywhere read.

## What must be built — T3 Developer Platform

- "We are looking for trusted agents that actually solve a problem with early but real signs of adoption." / "With T3 Developer Platform, you can now allow AI to work with the most sensitive and private information, without exposing it."
- T3 Agent Developer Kit (ADK) = "the official developer toolkit for building trusted AI agents on the T3 Network (T3N)"; "the first agent platform built for verifiable private computation."
- Stack: agent written with the **TypeScript SDK**; contracts written in **Rust, compiled to WASM** (a ready-made contract is also published). DoraHacks stack tags: Rust, WASM, Javascript.
- "Trusted AI agent" = agent running inside a hardware-isolated **TEE (Intel TDX)**: "your secrets, API keys, and private data stay encrypted inside a trusted execution environment (TEE) — your code can use them, but it cannot export them, and the AI model never sees them." The agent is a registered WASM contract holding its own secret keys inside the TEE — it can sign and send transactions without a human clicking approve, and only that contract can read its data. Attestations are verifiable; all network traffic goes through allowlisted, per-agent, auditable egress.
- Sensitive data handled: passports, KTP, payslips, bank statements, API keys, credentials, customer data. Principle: the agent only receives results/attestations (e.g. "over 21", "income verified", booking reference), never the raw values. Example: "your agent never sees the passport — only the sealed confirmation that Duffel accepted it."

## Judging criteria (quoted)

- **Traction (80%)** — "the solution with the highest user adoption during this period scores the highest. Gauged by: the credits consumed (provided by us) across your set of unique DIDs and your submitted user dashboard / analytics or any other proof."
- **Visibility (20%)** — "the submission with the highest hype and visibility online scores the highest. Gauged by: following our X and participating in our Developer TG group and social media content impressions, engagement for your solution. (remember to tag @terminal3io so that we can help you amplify!)"
- X: https://x.com/terminal3io (handle @terminal3io). Telegram Developer group: https://t.me/terminal3developer.
- Traction mechanics: (a) T3 credits consumed by the agent during the period, (b) counted per unique DID (not raw transaction count), (c) plus submitted user dashboard/analytics proof. No minimum threshold, formula, or public leaderboard. A new agent can be registered publicly right away and test credits are free/self-serve, so traction is mechanically possible — but real traction depends on bringing genuine unique-DID users in the ~24 days left, not on running it yourself.

## Submission requirements

- DoraHacks sidebar: "GitHub/Gitlab/Bitbucket Link Required" + "Demo Video Required". Public repo + demo video mandatory; no "live demo" requirement published. The Build form fields could not be verified without clicking Submit (not done in research). Outline asks for: agent overview & how it works (especially data-privacy protection), user dashboard/analytics or other proof, repo + video links.

## "Not for bounty hunters" (exact quote)

"Who should not participate? Bounty hunters and anyone who just spams projects by using AI to build hopefully to get some prizes. This is not for you. But if you prefer to move away from constantly having to rebuild shell products and want to start scaling something meaningful, we'd love to give you a headstart here!"
- Implication: this is not a build-and-forget prize hunt; they want a real product with early adoption that can scale into a company. "Can I build it with AI? Yes. But please refrain from simply submitting AI generated code actual execution for user adoption." — AI may be used, but not just submitting AI-generated code without real execution/adoption. **Existing builds MAY be submitted**: "Can it be an existing build? Yes. Your success will rely on how well you can integrate Terminal 3 Developer Platform SDK…"

## Extra perks

- T3 credits: "All T3 credits consumed during this period will be fully covered by Terminal 3." Banner: "Fully subsidised T3 credits during this period + continuous preferred pricing after". Exact caps / how to claim subsidy beyond the 20,000 test tokens are not detailed — questions go to the TG group.
- Google Cloud: "Post-grant top teams will also be referred to our partner Google Cloud to qualify for over $100,000 GCP credits as entires into their startup program" — a REFERRAL to qualify, not direct credits; only for top teams post-grant; final terms set by Google Cloud.
- Also: build included in the curated Agent Directory + plug into exclusive events with institutions/enterprises; dedicated T3 team support (technical + co-marketing) during the period.

## Getting started

- Docs linked from DoraHacks (https://docs.terminal3.io/docs/agent-devkit/overview) is **404**. Correct docs home: https://docs.terminal3.io/ (→ https://docs.terminal3.io/intro/about-t3). ADK: https://docs.terminal3.io/developers/adk/overview/what-is-adk. Quickstart: https://docs.terminal3.io/developers/adk/get-started/quickstart.
- Quickstart: `git clone https://github.com/Terminal-3/t3n-quickstart.git`, `cd t3n-quickstart`, `pnpm install`, `cp .env.example .env`, `pnpm run test` — needs Node.js 22+ and pnpm 9+; walkthrough ~20–30 min.
- Starter kit linked from DoraHacks (https://github.com/T3-Official/terminal3-ai-agent) is **404**, and the T3-Official GitHub org is also 404. Do not rely on it; use the quickstart repo above.
- Claim API key + credits: fill the form at https://www.terminal3.io/claim-page with an email → "You will receive an email with your API key and 20,000 test tokens." "Test tokens are free and you don't need approval to get them. Claiming a key is self-serve." Developer DID (did:t3n) + API key + free testnet credits via sign-up on the product page https://terminal3.io/products/agent-developer-kit.
- Registering a public agent (so traction counts): https://docs.terminal3.io/developers/agents/register-agent — agent contract must be "registered on T3N, listed in the public registry, and the agent uses its own identity, keys, and credits."

## Official examples (not winners — no winner list exists)

1. Private Document Vault / Private Doc Scanner — https://docs.terminal3.io/developers/adk/use-cases/private-doc-scanner; repo https://github.com/Terminal-3/private-doc-scanner (13 stars, 9 commits; Apache-2.0; reads passport/payslip/bank statement on-device then seals it into a T3 vault). Demo: https://experiments-eta-ten.vercel.app/
2. Flight Booking — https://docs.terminal3.io/developers/adk/use-cases/flight-booking; "z-tenant-flight lets your organisation agent search and book flights through the Duffel API without seeing who is flying"; sample repo Terminal-3/z-tenant-flight. Payroll Agent — Coming Soon.

## T3 Network context

"Terminal 3 is building the trusted compute layer for the agent economy… a decentralised network of secure enclaves (TEEs)… T3 Network (T3N)". "Trusted AI agents" = agents that "can verify what ran inside TEE, hold secrets without exposing them, and execute on-chain and off-chain transactions autonomously".

## BLOCKER CHECK — 3-BUIDL limit: NOT blocking

Deadline 24 Dec 2026 is AFTER the new-user cap lifts (~6 Dec 2026 21:12 WIB). The Build can be created/submitted once the limit lifts, with 18 days to spare. No slot juggling needed for this one.

## Proposed angle (for user approval)

**Private crypto-portfolio agent ("BrankasKoin")**: a Telegram-bot agent where users connect an exchange API key that stays sealed inside the T3 TEE — the agent computes portfolio value in IDR + alerts (reusing the SinyalKoin/CMC IDR pattern) without ever exposing the key, and the model never sees it. It reuses Angga's existing Telegram-bot audience and IDR work, solves a real trust problem (nobody wants to paste API keys into random bots), and is clearly different from the two official examples (doc vault, flight booking). Traction path: public agent on T3N + Telegram bot users (unique DIDs) + X posts tagging @terminal3io.
Honest caveat: 80% of the score is real user adoption — the build alone will not win; distribution to real users before 24 Dec is the actual work. The organizer explicitly excludes bounty-hunter spam, so this must be a genuine product push.
