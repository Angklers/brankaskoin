# BrankasKoin — Langkah Berikutnya (Riset)

> Riset saja, 1 Des 2026 ~10.00 WIB. TIDAK ada yang dieksekusi: tidak ada org,
> agen, kartu, deploy, atau klaim yang dibuat. Semua langkah di bawah ini
> terverifikasi dari sumber yang dikutip; yang belum terverifikasi ditandai
> ⚠️ dan harus dicek saat eksekusi.
>
> Deadline DoraHacks: **24 Des 2026 22.59 WIB**. Batas 3-BUIDL lepas
> ~6 Des 21.12 WIB — bukan penghambat (lihat `docs/RESEARCH.md`).

## 0. Status saat ini (terverifikasi)

- Tenant: `did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063` (label
  `testnet-dev`, status `active`) — `out/live-run.json`, log
  `out/live-run-v3i.log` (`authenticated`).
- Kontrak `brankaskoin-vault` **v0.3.0 id 1226**, nama
  `z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault`
  (v0.1.0 = id 1224, v0.2.0 = id 1225, keduanya superseded).
- **Portfolio live BERHASIL 1 Des ~09.47 WIB** (`out/live-portfolio.json`,
  diverifikasi ulang saat riset ini): 244 aset, total
  **Rp3.291.687.580**, `total_change_24h_pct` ada, `exchange: binance`,
  `key_fingerprint` = fingerprint kunci testnet. Self-grant sudah terpasang
  (`self-grant-set` di log v3i).
- SDK: `@terminal3/t3n-sdk@5.44.1` terinstal
  (`node_modules/@terminal3/t3n-sdk/`, `dist/index.d.ts` adalah sumber
  tipe yang dikutip di bawah). Testnet node:
  `https://cn-api.sg.testnet.t3n.terminal3.io`.
- Yang BELUM ada: organisation, agen, kartu ERC-8004, wiring `invoke()` di
  `src/` (bot masih pakai vault lokal + mock holdings), deploy Vercel,
  repo GitHub, video, registrasi/submit DoraHacks.

## 1. Urutan langkah (ringkas)

| # | Langkah | Perintah / call | Butuh Angga? |
|---|---------|-----------------|--------------|
| 1 | Buat organisation | `t3n org create --name "<nama>"` atau `t3n.createOrganisation(nama)` | Ya — nama org |
| 2 | Buat agen (org-owned) | `t3n agent create --org <org-did> --name "<nama>"` atau `t3n.createAgent(orgDid, nama)` | Ya — nama agen |
| 3 | Danai agen | `t3n agent fund --agent <did> --amount <base-units>` atau `t3n.fundAgent(did, toBaseUnits(n))` | Ya — jumlah kredit |
| 4 | Kartu agen (ERC-8004) | `t3n agent create-card --did <agent-did>` lalu `agent card-set` + `agent card-publish` | Ya — nama/deskripsi/layanan |
| 5 | Delegasi (member edge) | `t3n.updateMemberDelegation(fanOutGrant(...))` — grant `portfolio` + `check` ke agen | Tidak (pola sudah ada di `src/t3n.js`) |
| 6 | Agen memanggil kontrak | `invoke({ baseUrl, apiKey, request: { contract_id, function_name: "portfolio", pii_did, ... } })` | Tidak (kode; belum ditulis) |
| 7 | Wire bot → agen | `src/server.js`: ganti `holdingsSource` mock dengan `invoke()` + `AGENT_API_KEY` | Tidak (kode) |
| 8 | Deploy bot (Vercel) | Pola SinyalKoin: `api/index.js` + `vercel.json`, env vars, webhook Telegram | Tidak (deploy; webhook butuh token yang sudah ada) |
| 9 | Repo + video | Repo publik + video demo ≤3 menit | Ya — nama repo, isi/narasi video |
| 10 | Register + submit DoraHacks | Form DoraHacks (setelah batas 3-BUIDL lepas ~6 Des) | Ya — jawaban form saat dibuka |

Dua jalur onboarding agen ada di docs — **dipilih jalur org-owned** (langkah
2–4 di atas), bukan self-register. Alasannya: `docs/DESIGN.md` dan
`docs/RESEARCH.md` sudah menetapkan agen publik org-owned; jalur
self-register (`register-agent`) memberi agen kunci sendiri dari claim page
dan kartu publik langsung, tapi agen itu bukan milik org dan tidak bisa
didani dari saldo Angga. Jalur org-owned juga yang dipakai walkthrough
resmi (`create-organisation` → `agent create` → `agent fund` → grant →
`invoke`).

## 2. Langkah 1 — Buat organisation (terverifikasi)

Sumber utama:
`https://docs.terminal3.io/developers/adk/get-started/create-organisation`
(dibaca 1 Des 2026) dan `dist/index.d.ts` `T3nClient.createOrganisation`
(baris ~3125–3145).

### Kenapa butuh org meski sendirian

- "Agents pay for their own calls. When an agent calls a contract for you,
  the agent's own credit balance is charged — not yours, and not your
  tenant's. A new agent starts at zero."
- "Only an organisation admin can create an agent or move credit to one.
  … There is no individual-only path."
- "The organisation is a wrapper, not a move. Your tenant
  (`z:<your tid>:…`), your registered contracts and your maps stay exactly
  where they are. The organisation only owns and funds your agents — you
  don't re-register anything."

### Perintah

```bash
# CLI (menandatangani dengan T3N_API_KEY = kunci privat ETH claim-page)
npx -p @terminal3/t3n-sdk t3n org create --name "My Project" --env testnet --json
# → { "organisationDid": "did:t3n:0a1b2c...", "name": "My Project" }
```

```ts
// SDK — dari sesi t3n yang sudah terautentikasi (lihat §6 soal auth)
const orgDid = (await t3n.createOrganisation("My Project")).value;
```

### Parameter & aturan (dari `dist/index.d.ts`)

- Satu-satunya parameter: `name: string`, human-readable, **1–128 byte**.
- Dispatch `organisation-create-self` pada `tee:organisation/contracts`.
  Pemanggil menjadi **satu-satunya admin awal** (tidak bisa menominasikan
  admin lain); org selalu dibuat sebagai root. Pemanggil harus sudah
  terdaftar sebagai user; call ini **metered** dari kredit pemanggil
  sendiri (tidak ada biaya tetap yang dipublikasikan — lihat §5).
- Return: DID org `did:t3n:<40-hex>`.
- **TIDAK idempotent — setiap call membuat org baru.** Lindungi dengan
  guard (`if (!process.env.ORG_DID) { ... }`, pola yang sama dengan
  `scripts/live-run-grant.mjs`) dan simpan DID-nya segera. Kalau DID
  hilang, jangan buat org baru: `(await t3n.myOrgs()).map(d => d.value)`
  menampilkan org yang sudah dimiliki (`T3nClient.myOrgs()`,
  `dist/index.d.ts` ~3825).
- Saldo org baru = **nol**. Itu normal — agen TIDAK didanai dari saldo org
  (lihat langkah 3).

## 3. Langkah 2 — Buat agen org-owned + danai (terverifikasi)

Sumber: halaman yang sama (§2–3) dan `dist/index.d.ts`
`T3nClient.createAgent` (~3371–3447), `fundAgent` (~3460–3500).

### Buat agen

```bash
npx -p @terminal3/t3n-sdk t3n agent create --org "$ORG_DID" --name "Vault Checker" --env testnet --json
# → { "agentDid": "did:t3n:1a2b3c...", "apiKey": "t3n_key_43c0...",
#     "keyId": "43c0...", "organisationDid": "did:t3n:0a1b2c...", ... }
```

```ts
const agent = await t3n.createAgent(orgDid, "BrankasKoin");
// → { agentDid: Did, apiKey: string, keyId: string, agentUri?, cardEntryId? }
```

Yang terjadi (satu transaksi atomik, dari `dist/index.d.ts`):

- Wallet secp256k1 baru dicetak **di dalam TEE** untuk agen; kunci privat
  mentahnya tidak pernah keluar dari TEE. Sebagai gantinya kontrak mencetak
  **bearer API key opaque** `t3n_key_<key_id_hex>.<secret_hex>` + `keyId`
  (16 hex) — **dikembalikan tepat sekali, tidak pernah disimpan atau bisa
  dipulihkan**. Penangkapannya wajib langsung: simpan terenkripsi
  (Secure Vault sebagai konektor, seperti `custom.terminal3`), JANGAN
  pernah ke repo/log/chat. Key ini yang dikirim verbatim di header
  `X-T3N-Api-Key` pada `POST /api/invoke` stateless.
- Transaksi yang sama menulis registry record agen (owner binding + link
  publish-consent org) dan meng-host **kartu PRIVAT** di scope
  `agent-cards` milik org (isi `options.card` bila diberikan, kalau tidak
  kontrak membuat kartu default — bahkan bisa menamai DID agen yang baru
  dicetak di transaksi yang sama).
- Kartu **sengaja TIDAK dipublish** — agen org-owned tidak boleh menjadi
  world-discoverable sebagai efek samping provisioning. Publish eksplisit
  di langkah 4 (`agentCardPublish`; consent link sudah ada dari pembuatan).
- `options.agentUri` **opsional**: kartu yang di-host T3N disajikan di
  `/api/agent-card/<did>`, jadi agen tidak butuh URI eksternal. Isi hanya
  untuk mencatat endpoint eksternal di `AgentService` dokumen DID.
- `options.defaultCard === false` menonaktifkan kartu default (pakai bila
  kartu custom disiapkan dulu).
- **JANGAN pakai `--initial-credits` / `initialCredits`**: dananya diambil
  dari saldo org — yang nol — sehingga pembuatan GAGAL. Danai dari saldo
  pribadi di langkah berikut.
- Nama agen: human-readable, **1–128 byte**. Pemanggil harus admin org.
  Penolakan apa pun = tidak ada yang dibuat (all-or-nothing).

### Danai agen

```bash
# 5 kredit = 5.000.000 base units (1 kredit = 1.000.000 base units)
npx -p @terminal3/t3n-sdk t3n agent fund --agent "$AGENT_DID" --amount 5000000 \
  --note "initial credit" --env testnet
```

```ts
import { toBaseUnits } from "@terminal3/t3n-sdk";
await t3n.fundAgent(agentDid, toBaseUnits(5)); // 5 kredit
```

- Tanpa `--from-org` / `fromOrg`, dana datang dari **saldo pribadi
  pemanggil** — jalur yang benar untuk org satu orang. (Dari saldo org
  mustahil: saldonya nol.)
- Syarat: pemanggil meng-admin org tempat agen menjadi member; saldo
  mencukupi. "Never fund yourself: it's refused with 'cannot fund yourself'."
- Agen baru mulai dari **nol kredit**; setiap metered action ditagih ke
  saldo DID agen sendiri — agen yang belum didanai gagal di call pertama.
- Cek saldo sendiri: `t3n.getBalance()` → `{ available, reserved, … }`
  (base units) atau CLI `t3n token balance --env testnet`; tampilkan
  dengan `formatTokens(...)`.
- ⚠️ **Tidak ada call yang menampilkan saldo agen**, dan `getUsage()`
  tidak mencatat transfer pendanaan — catat manual berapa yang sudah
  didanakan.
- Walkthrough memakai **5 kredit** (cukup untuk contoh `check` saja).
  Flight Booking butuh ≥300 kredit. BrankasKoin per panggilan `portfolio`
  melakukan 2 HTTPS outbound (Binance + CMC) + komputasi — anggaran
  realistis dibahas di §5; putuskan jumlahnya bersama Angga (lihat
  §8, keputusan #6).

## 4. Langkah 3 — Kartu agen ERC-8004 (terverifikasi)

Sumber:
`https://docs.terminal3.io/developers/agents/register-agent` (dibaca
1 Des 2026; teks lengkap diverifikasi juga lewat mirror GitHub
`ParcelGuard-AI/docs/terminal3/register-agent.md`),
`https://docs.terminal3.io/developers/agents/provision-org-agent`,
`dist/index.d.ts` `AgentCardSetInput` (~4681), `agentCardSet` /
`agentCardPublish` / `agentCardGet` (~5071–5091),
`AGENT_CARDS_SCOPE = "agent-cards"` (~4406).

### Apa itu kartu agen ERC-8004

- Dokumen JSON mengikuti format registrasi
  [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) (`type:
  "https://eips.ethereum.org/EIPS/eip-8004#registration-v1"`).
  ERC-8004 adalah standar tiga registry ringan untuk agen tanpa trust
  awal: **Identity Registry** (handle ERC-721 yang resolve ke file
  registrasi agen), **Reputation Registry**, **Validation Registry**
  (sumber: `https://eip.tools/eip/8004`).
- Di T3N, kartu mendeskripsikan agen + mendaftarkan service endpoint-nya
  (termasuk kartu agen A2A). **T3N meng-host dan menyajikan kartu** —
  tidak butuh bucket/pinning/web server eksternal.
- **Registrasi ≠ izin.** Dikutip dari docs: "Onboarding, not permissions.
  This page gives an agent an *identity* and a *card*. It does not grant
  the agent access to anything — no user data, no contract functions."
  Izin diberikan terpisah lewat delegasi (§5 di bawah).

### Isi kartu (contoh resmi dari docs)

```json
{
  "type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  "name": "My T3N Agent",
  "description": "REPLACE: what your agent does",
  "services": [
    { "name": "A2A", "endpoint": "https://agent.example/.well-known/agent-card.json", "version": "0.3.0" },
    { "name": "MCP", "endpoint": "https://mcp.agent.example/", "version": "2025-06-18" },
    { "name": "DID", "endpoint": "did:t3n:REPLACE_WITH_YOUR_DID", "version": "v1" }
  ],
  "x402Support": false,
  "active": true,
  "registrations": [],
  "supportedTrust": ["tee-attestation"]
}
```

- **Batas: seluruh kartu < 16 KiB** — divalidasi lokal oleh SDK
  (non-empty / ≤16 KiB / JSON valid) dan ditegakkan kontrak saat publish.
- Sebelum publish: arahkan endpoint A2A ke URL `.well-known/agent-card.json`
  agen yang sebenarnya, MCP ke server MCP (atau **hapus service yang
  tidak ditawarkan**), dan pastikan endpoint DID adalah DID agen
  (`--did` mengisinya otomatis).

### Scaffold kartu

```bash
t3n agent create-card --did "$AGENT_DID"
# Interaktif: name, description, image, service yang disertakan (A2A / MCP / DID).
# Mode script/CI: --out <file> (default agent-card.json), --name, --description,
#   --image, --did, --x402, --force (timpa file lama)
```

### Host + publish — jalur org-owned (yang dipakai BrankasKoin)

`createAgent` sudah meng-host kartu privat (default atau `options.card`).
Untuk menggantinya dengan kartu hasil scaffold + mempublish:

```bash
# 1. Tulis kartu (butuh akses tulis scope 'agent-cards' milik org — lihat bawah)
t3n agent card-set --owner "$ORG_DID" --agent "$AGENT_DID" --file agent-card.json
# 2. Publish ke map world-readable public:agent_cards
t3n agent card-publish --owner "$ORG_DID" --agent "$AGENT_DID"
```

SDK (dari sesi yang sudah terautentikasi — lihat §6):

```ts
import { createOrgDataClientFromSession } from "@terminal3/t3n-sdk";
const orgData = createOrgDataClientFromSession(t3n, getNodeUrl());
// ownerDid = DID org, agentDid = DID agen, card = string JSON ≤16 KiB
await orgData.agentCardSet({ ownerDid: orgDid, agentDid, card: cardJson });
await orgData.agentCardPublish({ ownerDid: orgDid, agentDid });
```

- `agentCardPublish` memvalidasi byte tersimpan lalu menyalinnya ke map
  `public:agent_cards`, disajikan di `GET /api/agent-card/{did}`.
  Publish atas DID agen pihak ketiga mensyaratkan registry record agen
  menamai owner ini (consent link) — untuk agen org-owned link itu sudah
  ditulis `createAgent`.
- **Akses tulis kartu:** butuh akses tulis scope `agent-cards` milik org.
  Pada `tee:org-data/contracts` ≥ 2.10.0, **admin org** juga boleh menulis
  (sama seperti scope writer); di bawah versi itu hanya scope writer.
  Bila ditolak, beri akses sekali:
  `t3n org writers-add --org <did> --scope agent-cards --writer <did-Anda>`
  (SDK: `orgData.setWriters({ orgDid, scope: "agent-cards", ... })`).
  Catatan CLI: "org admins manage policy, scope writers manage data, and
  the two are separate."
- Jalan pintas `t3n agent host-card --file agent-card.json` (set + publish
  satu langkah) adalah untuk agen **self-owned** (default owner = diri
  sendiri); untuk agen org-owned pakai `card-set` + `card-publish`
  dengan `--owner`/`--agent`.
- Alternatif lain (bukan yang dipakai): `t3n agent set-card --uri "<https
  url>"` hanya mencatat URL di `AgentService` dokumen DID + meng-host
  kartu default minimal (lewati dengan `--no-card`).

### Verifikasi (publik, tanpa auth)

```bash
curl https://cn-api.sg.testnet.t3n.terminal3.io/api/agent-card/"$AGENT_DID"
# → agent-card.json, disajikan verbatim
t3n agent registry "$AGENT_DID" --env testnet
# → id + agent: https://<node>/api/agent-card/did:t3n:...
t3n did get "$AGENT_DID"   # dokumen DID (AgentService endpoint)
```

Bila endpoint mengembalikan kartu, agen terdaftar dan discoverable di T3N.
Update kapan saja: edit JSON + ulangi `card-set`/`card-publish`; cabut
dengan `t3n agent card-unpublish`.

### Keputusan isi kartu untuk BrankasKoin (butuh Angga — lihat §8)

- `name`: "BrankasKoin" (disarankan).
- `description`: kalimat Indonesia/Inggris soal portofolio privat di TEE.
- `services`: **DID-only untuk v1** (disarankan — tidak butuh server
  eksternal). A2A baru ditambahkan setelah bot ter-deploy di Vercel dan
  menyajikan `/.well-known/agent-card.json`; MCP tidak ditawarkan (tidak
  ada server MCP).
- `image`: opsional — tidak ada logo; bisa dikosongkan.
- `x402Support`: `false` (tidak ada pembayaran; testnet gratis).

## 5. Delegasi + pemanggilan agen (terverifikasi)

Sumber:
`https://docs.terminal3.io/developers/adk/get-started/member-delegation.md`,
`https://docs.terminal3.io/developers/adk/get-started/walkthrough/invoke-contract.md`
("4. Store, grant and check"), `dist/index.d.ts`
`T3nClient.updateMemberDelegation` / `fanOutGrant`, dan pola yang sudah
ada di `src/t3n.js` (`buildSelfGrant`, `grantSelfEgress`).

### Auth ≠ authorization

- Autentikasi membuktikan identitas agen. **Tidak memberi izin memanggil
  apa pun.** Pemilik data (data owner) harus memberi grant eksplisit per
  fungsi — ini yang membuat agen bisa memanggil kontrak.
- Agen tanpa grant → ditolak sebelum kontrak jalan:
  `Forbidden (function_not_delegated)` (403 via `invoke()`). Grant tanpa
  host → kontrak jalan tapi outbound gagal `host/http.egress_denied`.

### Grant member (member edge) — yang dipakai walkthrough

```ts
import { fanOutGrant, type BoundGrant } from "@terminal3/t3n-sdk";

// Ditandatangani data owner (di walkthrough: Angga sebagai customer + developer).
// updateMemberDelegation = read-merge-write (aman); JANGAN panggil raw
// `member-delegation-update` — itu MENGGANTI SELURUH dokumen delegasi.
await t3n.updateMemberDelegation(
  fanOutGrant<BoundGrant>(
    {
      grantee: agentDid,
      contract_id: "z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault",
      scopes: [], // baca: readOnlyScopes(["vault", "secrets"]) bila perlu
      allowed_hosts: ["testnet.binance.vision", "pro-api.coinmarketcap.com"],
    },
    ["portfolio", "check"], // SATU fungsi per baris grant
  ),
);
```

Bentuk grant (semua key `snake_case` di wire; camelCase ditolak):

| Field | Wajib | Isi untuk BrankasKoin |
|---|---|---|
| `grantee` | ya | DID agen |
| `contract_id` | ya | `z:<tid>:brankaskoin-vault` persis (`"*"` TIDAK mencakup kontrak tenant) |
| `function` | ya | satu fungsi per baris: `portfolio`, `check` (dua baris) |
| `scopes` | ya | path data `{ path, access }`; hanya `"read"` yang ditegakkan saat ini; bangun dengan `readOnlyScopes(paths)` |
| `version_req` | tidak | semver kontrak; kosong = semua versi (isi `0.3.0` bila mau dikunci) |
| `allowed_hosts` | tidak | `["testnet.binance.vision", "pro-api.coinmarketcap.com"]` — kosong = tidak ada egress |
| `window` | tidak | time-box `{ valid_from_secs, valid_until_secs }`; **grant kedaluwarsa setelah 90 hari secara default — perbarui dengan cara yang sama** |

- **JANGAN PERNAH grant `store` / `forget`** — `store` hanya self-only
  dan kontrak menolak delegated call apa pun untuknya (walkthrough:
  `store` via agen → 403, sesuai harapan).
- Org delegation adalah edge kedua (admin org memberi otoritas atas
  kontrak org via `OrgDataClient.setDelegation`); call di jalur delegasi
  butuh KEDUA edge lolos, dan `checkDelegation()` melaporkan edge mana
  yang hilang (`member_delegation_not_found` / `org_delegation_...`).
  ⚠️ Untuk kontrak tenant seperti vault ini, walkthrough resmi hanya
  menunjukkan member edge — saat eksekusi, bila `invoke()` 403,
  diagnosis dulu dengan `checkDelegation()` sebelum berasumsi org edge
  juga diperlukan.
- ⚠️ **Siapa yang memberi grant:** pemilik data. Untuk demo, Angga
  sebagai customer memberi grant ke agen atas kontraknya sendiri
  (persis walkthrough). Untuk pengguna beneran, **setiap pengguna harus
  memberi grant sendiri dari sesi mereka** — lihat catatan model
  multi-user di §9.

### Agen memanggil kontrak (stateless `invoke()`)

```ts
import { invoke, InvokeError } from "@terminal3/t3n-sdk";

const result = await invoke({
  baseUrl: getNodeUrl(), // https://cn-api.sg.testnet.t3n.terminal3.io
  apiKey: process.env.AGENT_API_KEY!, // t3n_key_<...> — JANGAN T3N_API_KEY
  request: {
    contract_id: "z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault",
    contract_version: "0.3.0",
    function_name: "portfolio",
    pii_did: customerDid, // data owner yang diwakili call ini
    input: { /* input portfolio */ },
  },
});
```

- `invoke()` = satu POST ke `/api/invoke`, autentikasi hanya dengan API
  key — tanpa handshake, tanpa `Session-Id`, tanpa session state. Cocok
  untuk webhook/serverless (bot Telegram).
- Aturan transport tetap: HTTPS wajib (kecuali loopback lokal); tidak
  mengikuti redirect (3xx = `InvokeError`); `apiKey` kosong ditolak
  sebelum request. Error `InvokeError` menyembunyikan body (kunci tidak
  bisa bocor lewat error).
- **Agen yang membayar call itu** — dari saldo DID agen sendiri (bukan
  saldo Angga). `pii_did` di request = target delegasi; kosongkan untuk
  self-call.
- 403 dari `invoke()` artinya SAMA untuk "tidak didelegasi" dan "kredit
  agen habis" — bedakan dengan `checkDelegation()` dan cek saldo/dana.
- Discovery ber-key tersedia: `discoverWhoami`, `discoverListContracts`,
  `discoverCheckDelegation`, `discoverDescribeContract`,
  `discoverDescribeFunction` (credential + baseUrl yang sama).
- Self-call (Angga memanggil kontraknya sendiri, tanpa `pii_did`) tidak
  butuh grant untuk jalan; self-grant hanya menentukan `allowed_hosts`
  egress — pola ini yang sudah dipakai `buildSelfGrant` /
  `grantSelfEgress` di `src/t3n.js` dan sudah terbukti live (v3i).

## 6. Dua rute eksekusi (auth) — keputusan penting

Ada dua cara menjalankan langkah 1–5. Keduanya terverifikasi; pilih satu
sebelum eksekusi (keputusan #7 di §8).

### Rute A — CLI (`t3n`), butuh kunci privat mentah

- Semua perintah di atas dalam bentuk `npx -p @terminal3/t3n-sdk t3n ...`
  menandatangani dengan `T3N_API_KEY` = kunci privat ETH dari claim-page.
- Masalah yang sudah diketahui proyek ini (lihat `src/t3n.js` header):
  kunci itu dipegang sebagai surrogate `hsurr:...` di konektor
  `custom.terminal3`, dan `eth_get_address(apiKey)` menolak surrogate
  sebelum request apa pun. CLI di VM ini TIDAK bisa jalan dengan
  surrogate — butuh nilai kunci mentah di mesin yang menjalankan CLI.
- Angga pernah melihat kunci itu sekali di claim-page (30 Nov ~23.50 WIB);
  bila tidak disimpan, rute ini buntu sampai kunci diambil ulang
  (apakah claim-page menampilkannya lagi — ⚠️ belum terverifikasi).

### Rute B — SDK dari sesi email-OTP (disarankan)

- Semua method yang sama ada sebagai method `T3nClient` /
  `SessionOrgDataClient` dan bisa dipanggil dari sesi yang sudah
  terautentikasi: `createOrganisation`, `createAgent`, `fundAgent`,
  `updateMemberDelegation` ada di `T3nClient` (`dist/index.d.ts`
  ~3125–3500); `agentCardSet` / `agentCardPublish` /
  `agentCardGet` / `setWriters` / `listAgents` ada di
  `SessionOrgDataClient` yang dibangun dengan
  `createOrgDataClientFromSession(t3n, baseUrl)` — "callers get the
  identical method surface as `OrgDataClient` without needing a raw ETH
  secret key."
- Ini pola yang SUDAH dipakai proyek ini: `connectT3nOtp` di `src/t3n.js`
  + `scripts/live-run-grant.mjs` (login OTP → register → grant →
  portfolio). Skrip baru (`scripts/org-agent-setup.mjs`, belum ditulis)
  tinggal mengikuti pola yang sama.
- Biaya rute ini: **satu login OTP saat eksekusi** — Angga merelay kode
  (TTL 1 menit, pola `.otp-code` yang sudah ada). Tanpa OTP, tidak ada
  sesi; tanpa sesi, tidak ada call.

## 7. Biaya / kredit (terverifikasi, sebagian)

- Satuan: **1 kredit = 1.000.000 base units** (`toBaseUnits` /
  `formatTokens` di `@terminal3/t3n-sdk`; `BASE_UNITS_PER_TOKEN` di
  `@terminal3/t3n-client`). Contoh docs: 5 kredit = `5000000`.
- Yang metered (docs Tokens,
  `https://docs.terminal3.io/t3n/how-t3n-works/tokens.md`): fuel komputasi
  WASM, host-function calls (`kv.put`, `cas.write`, …), deposit + sewa
  storage, registrasi kontrak. "Every T3N identity … can hold a T3N
  token balance. A metered operation and its token charge commit as a
  single atomic transaction."
- **Charge-on-attempt**: kontrak yang mulai jalan lalu error/panic/
  kehabisan token tetap ditagih untuk kerja yang sudah dikonsumsi;
  tulisannya di-rollback tapi kerja yang terpakai tetap ditagih. Hati-hati
  dengan retry loop.
- Docs menyebut provisioning + card writes mengonsumsi kredit ("Provisioning
  and card writes consume credits → Tokens"), tapi **tidak ada tarif
  tetap yang dipublikasikan** untuk `org create` / `agent create` /
  card write — besarannya baru terlihat dari `token usage` setelah jalan.
  ⚠️ Catat pemakaian sebelum/sesudah setiap langkah saat eksekusi
  (`t3n token usage`, `t3n token balance`).
- Saldo awal: 20.000 test credits dari claim-page (30 Nov). Saldo saat ini
  ⚠️ belum dicek (butuh sesi terautentikasi) — cek dulu dengan
  `t3n.getBalance()` / `t3n token balance` sebelum mendanai agen.
- Perks hackathon (dari `docs/RESEARCH.md`): "All T3 credits consumed
  during this period will be fully covered by Terminal 3" + "Fully
  subsidised T3 credits during this period" — cara klaim subsidi di luar
  20.000 test token tidak dirinci; tanyakan di grup TG bila saldo
  menipis.
- Catatan ganjil (dilaporkan apa adanya): halaman Tokens menulis "Tokens
  are currently non-transferable. Transferrability is coming soon."
  — sementara walkthrough resmi mendanai agen dari saldo pribadi lewat
  `agent fund` / `fundAgent` (yang di SDK disebut
  `tee:admin.agent-credit-transfer`). Keduanya dikutip verbatim; jalur
  pendanaan yang dipakai adalah yang di walkthrough.

## 8. Langkah 4–5 (sketsa — dari workspace, bukan riset baru)

### Deploy bot ke Vercel

- `src/server.js` (node:http): `GET /` landing, `GET /health`,
  `POST /webhook` → `bot.handleUpdate()`. `npm start` = `node
  src/server.js`; `PORT` + `TELEGRAM_BOT_TOKEN` dari env. Saat dijalankan
  langsung, bot memakai polling (`pollOnce` tiap 1 detik) — **di Vercel
  harus webhook, bukan polling**.
- Pola yang sudah terbukti di SinyalKoin (`~/workspace/cmc-api-hackathon/`):
  `api/index.js` (serverless entry yang mengekspor app Express) +
  `vercel.json` (rewrite semua rute → `/api/index`); push ke GitHub →
  Vercel auto-redeploy (rute deploy via MCP rusak: `list_projects` 403).
- ⚠️ **Belum ter-wire:** `buildAgent()` di `src/server.js` masih memakai
  `createLocalVault()` + holdings mock. Sebelum deploy, `holdingsSource`
  harus diganti dengan `invoke()` memakai `AGENT_API_KEY` (pii_did =
  DID Telegram user yang bersangkutan) — ini pekerjaan kode, bukan
  keputusan Angga.
- Env vars yang dibutuhkan di Vercel: `TELEGRAM_BOT_TOKEN` (sudah ada),
  `CMC_API_KEY` (opsional, mode Pro), `AGENT_API_KEY` (baru, dari langkah
  2 — simpan sebagai secret Vercel, JANGAN di repo), `WEBHOOK_URL`
  (`https://<domain>/webhook`).
- Caveat yang sama seperti SinyalKoin: scheduler alert 60 detik +
  `AlertStore` in-memory (`agent.js`: `this.alerts = new Map()`) tidak
  persist antar invokasi serverless — alert one-shot bisa hilang saat
  fungsi dingin.

### Repo + video + submit DoraHacks

- Syarat (dari `docs/RESEARCH.md`): repo publik + video demo wajib.
  Repo belum ada. Nama yang disarankan: `brankaskoin`.
- Video: pola dua proyek sebelumnya 100 detik (Remotion, 1280×720, h264,
  muted) — DoraHacks menerima video <3 menit; URL video harus tautan
  langsung `https://raw.githubusercontent.com/...` (validator menolak blob
  GitHub — pelajaran dari Aevum/Reactive/CMC).
- Submit Build setelah batas 3-BUIDL lepas (~6 Des 21.12 WIB); form
  registrasi DoraHacks baru terlihat saat dibuka (di Reactive/CMC form
  menanyakan track, pengalaman, solo/tim, sumber info, "looking for
  teammates", email CMC). Isi form T3 belum bisa dipastikan dari riset.
- Traction (80% nilai): dihitung dari kredit yang dikonsumsi di seluruh
  DID unik + dashboard/analytics yang disubmit. Visibility (20%): follow
  X `@terminal3io`, gabung `https://t.me/terminal3developer`, tag
  `@terminal3io`. Tanpa pengguna beneran sebelum 24 Des, build saja
  tidak menang — ini pekerjaan distribusi, bukan kode.

## 9. Yang bisa dikerjakan TANPA Angga (persiapan, tanpa mengubah state)

1. **Draf `agent-card.json`** (nama, deskripsi, services DID-only,
   `x402Support: false`) — semua field kecuali endpoint DID sudah bisa
   ditulis; endpoint DID diisi setelah langkah 2.
2. **Tulis `scripts/org-agent-setup.mjs`** mengikuti pola
   `scripts/live-run-grant.mjs` (login OTP → guard `myOrgs()` →
   `createOrganisation` → `createAgent` → `fundAgent` →
   `agentCardSet` → `agentCardPublish` → verifikasi `GET
   /api/agent-card/<did>`), lengkap dengan penyimpanan DID + `keyId`
   ke file hasil (bukan `apiKey` mentah — itu ke Secure Vault).
   Menulis skrip ≠ menjalankannya.
3. **Wire `invoke()` ke bot**: tambah `holdingsSource` T3N di
   `src/server.js` / modul baru (panggil `invoke()` dengan
   `AGENT_API_KEY` dari env + `pii_did` per user), + unit test pola
   yang sama seperti `test/run-tests.mjs`.
4. **Siapkan entry Vercel** (`api/index.js` + `vercel.json`, salin pola
   SinyalKoin) + uji lokal `/health` dan `/webhook`.
5. **Draf README + `SUBMISSION.md`** (deskripsi, arsitektur, link) —
   mengikuti `SUBMISSION.md` Reactive/CMC.
6. **Cek publik tanpa auth**: `t3n agent registry <did>` /
   `GET /api/agent-card/<did>` — baru berguna setelah agen ada.

Yang TIDAK bisa tanpa Angga: login OTP (butuh kode 1 menit darinya),
nama org/agen, jumlah dana, isi kartu final, dan segala yang butuh
kunci privat mentah.

## 10. Keputusan yang butuh jawaban Angga

1. **Nama organisation** (1–128 byte). Usulan: `BrankasKoin`.
   Sekali dibuat tidak bisa di-undo sembarangan (ada
   `updateOrganisation` untuk rename dan delete org, tapi hindari
   membuat dua org karena lupa DID).
2. **Nama agen** (1–128 byte). Usulan: `BrankasKoin` (sama dengan produk).
3. **Deskripsi kartu** (Indonesia atau Inggris? satu-dua kalimat) +
   **image** (ada logo? kalau tidak, kosongkan).
4. **Service di kartu**: DID-only (disarankan untuk v1) atau tambah A2A
   setelah deploy Vercel (butuh endpoint `/.well-known/agent-card.json`
   yang disajikan bot)? MCP: tidak.
5. **`x402Support`**: `false` (disarankan — tidak ada pembayaran).
6. **Jumlah dana awal agen**: walkthrough memakai 5 kredit; use case
   outbound (Flight Booking) butuh ≥300. Usulan: **50 kredit** awal
   dari 20.000 test credits, top-up bila habis (saldo agen tidak bisa
   dilihat — catat manual). Butuh persetujuan karena memakai saldonya.
7. **Rute eksekusi**: (A) CLI dengan kunci privat mentah claim-page
   (butuh kuncinya — masih disimpan?) atau (B) SDK via login email-OTP
   (disarankan; butuh Angga merelay kode 1 menit saat run).
8. **Penyimpanan `apiKey` agen** (`t3n_key_...`, tampil sekali saja):
   simpan sebagai konektor Secure Vault (seperti `custom.terminal3`)?
   JANGAN pernah di repo/log/chat — butuh persetujuan penyimpanannya.
9. **Model multi-user**: demo hanya dengan kunci Angga sendiri (yang
   sudah jalan), atau bangun onboarding per-user (setiap user punya
   tenant sendiri + memberi grant sendiri + seed kunci sendiri)?
   ⚠️ Yang kedua adalah model produksi yang benar, tapi butuh
   pekerjaan besar (registrasi tenant per user, UI grant, seed kunci
   dari perangkat user). Untuk deadline 24 Des, rekomendasinya:
   demo + traction dengan kunci Angga dulu, sambil mendokumentasikan
   model per-user sebagai "berikutnya" — putuskan sebelum langkah 5.
10. **Repo + video**: nama repo (`brankaskoin`?), siapa narasi video
    (suara Angga sendiri atau teks saja?), adegan apa yang ditampilkan
    (aliran sealed-key live adalah nilai jualnya).
11. **Traction**: siapa pengguna pertama? (audiens Telegram SinyalKoin
    adalah jalur paling masuk akal.) Tanpa jawaban ini, langkah 1–5
    hanya menghasilkan agen yang tidak dipakai siapa pun — dan Traction
    80% tidak bergerak.

## 11. Risiko & catatan jujur

- **Auth adalah risiko terbesar.** CLI butuh kunci privat mentah (rute A
  kemungkinan buntu bila kunci tidak tersimpan); rute B butuh OTP 1 menit
  yang sudah 9× gagal/kedaluwarsa semalam. Rencanakan eksekusi saat Angga
  standby dengan Gmail terbuka.
- **Org tidak idempotent.** Satu call = satu org baru. Guard + simpan DID
  adalah bagian dari skrip, bukan opsional.
- **`apiKey` agen tampil sekali.** Hilang = buat agen baru (agen lama
  harus di-`delete` — dan `agent delete` mematikan semua API key-nya).
  Tangkap dan simpan terenkripsi SEBELUM lanjut ke langkah berikut.
- **Grant kedaluwarsa 90 hari** — untuk demo Desember tidak masalah, tapi
  catat tanggalnya bila agen dipakai lebih lama.
- **Kartu ≠ izin.** Agen yang terdaftar publik tetap tidak bisa memanggil
  apa pun sampai ada delegasi member. Jangan anggap publish = selesai.
- **Tidak ada visibilitas saldo agen.** Dana agen harus dicatat manual;
  kehabisan kredit terlihat sebagai 403 yang sama dengan "tidak
  didelegasi" — diagnosis dengan `checkDelegation()` dulu.
- **Biaya per call tidak dipublikasikan sebagai tarif tetap.** Anggaran
  kredit langkah 3 adalah perkiraan; ukur nyata dengan `token usage`
  setelah beberapa panggilan `portfolio` live.

## Sumber (semua dibaca saat riset ini)

- Docs T3:
  `https://docs.terminal3.io/developers/adk/get-started/create-organisation`
  (diperbarui 2026-11-17),
  `https://docs.terminal3.io/developers/agents/register-agent`
  (diperbarui 2026-11-23),
  `https://docs.terminal3.io/developers/agents/provision-org-agent`
  (diperbarui 2026-11-23),
  `https://docs.terminal3.io/developers/adk/get-started/member-delegation.md`,
  `https://docs.terminal3.io/developers/adk/get-started/walkthrough/invoke-contract.md`,
  `https://docs.terminal3.io/t3n/how-t3n-works/tokens.md`,
  indeks `https://docs.terminal3.io/llms.txt`.
- SDK terinstal: `@terminal3/t3n-sdk@5.44.1`,
  `node_modules/@terminal3/t3n-sdk/dist/index.d.ts`
  (`T3nClient.createOrganisation` ~3125, `createAgent` ~3371,
  `fundAgent` ~3460, `AgentCardSetInput` ~4681,
  `agentCardSet`/`agentCardPublish` ~5071, `SessionOrgDataClient`
  ~5117, `AGENT_CARDS_SCOPE` ~4406, `T3nClient.myOrgs` ~3825,
  `getBalance` ~2963), README SDK (claim-page, OTP login, env).
- Standar: `https://eips.ethereum.org/EIPS/eip-8004` (ERC-8004:
  Identity/Reputation/Validation registries).
- Workspace: `docs/RESEARCH.md`, `docs/DESIGN.md`, `src/t3n.js`
  (pola OTP + self-grant), `src/agent.js`, `src/server.js`,
  `package.json`, `out/live-portfolio.json` (total Rp3.291.687.580,
  244 aset), `out/live-run-v3i.log` (portfolio live 1 Des ~09.47 WIB).
- Pola deploy: `~/workspace/cmc-api-hackathon/api/index.js` +
  `vercel.json` (SinyalKoin, live).
