# Loan agreements by sound

Chirp makes an informal loan between two people clear and tamper-proof. The lender's phone chirps the terms to the borrower's phone. Both people check a 6-digit match code, both phones sign, and each phone keeps a record that anyone can check later.

This document is the reference for the messages, the signing rules, and the handshake. The code is in `src/agreement/`.

## How it works

1. **The lender fills in the terms.** They type them, or describe the deal (typed or spoken, Thai or English) and the AI fills the form. The lender checks every field. Red flags are shown, for example interest above Thailand's 15% legal cap for loans between individuals (Civil and Commercial Code s.654). The lender holds **Send to borrower** for 1.5 s.
2. **The lender's phone chirps the terms.** The borrower's phone shows the agreement in Thai and English, can read it aloud, and shows the match code. Both people check that their codes match.
3. **The borrower holds Sign for 1.5 s**, and their phone chirps their signature. The lender's phone checks it, signs automatically, and chirps the lender's signature back.
4. **A phone shows Agreed only when it holds the terms plus both valid signatures.** Once it has finished chirping, it plays a short chime, vibrates where the phone can, and shows a full-screen green "ตกลงกันแล้ว / Agreed" panel with a summary. iPhones have no vibration API for web pages, so the panel and chime are the dependable confirmation there. Either phone can export the signed record (QR code or file), and anyone can check a record.

Nothing needs a network connection except the optional AI step.

**Language.** Each phone shows Thai or English, chosen on first launch (`src/agreement/lang.ts`). The agreement text is rendered in both languages from the signed record, so the two phones can use different languages and still hold the same agreement.

## Interest and the payment schedule (a form helper only)

The lender doesn't type the amount per payment. They enter the amount, an interest rate (% per month or % per year), how long to repay (days, weeks or months), and how often to pay (chips: daily, weekly, every 2 weeks, monthly, or once at the end). The form works out the schedule (`src/agreement/schedule.ts`) with simple, flat interest, the way informal Thai loans are usually quoted:

- % per year = 12 × % per month, and 0% is allowed. A month is 30 days.
- Total interest = amount × (yearly rate ÷ 100) × (repayment days ÷ 365). Total to repay = amount + total interest.
- Days between payments: daily 1, weekly 7, every 2 weeks 14, monthly 30. Number of payments = max(1, floor(repayment days ÷ days between)), at most 120. "Once at the end" is one payment on the last day, at most 365 days away.
- Amount per payment = total to repay ÷ number of payments, **rounded up** to whole baht. The form says when rounding added a few baht.
- The first payment defaults to today + days between, and can be changed.

**The interest rate is not sent and not signed.** The terms message is exactly as above: the amount lent, the number of payments, the amount per payment and the days between them. Both phones work out the total interest in baht, and the real yearly cost, from those same signed numbers, so they always show identical figures. The real yearly cost is the effective rate used by the red flags. The form shows it next to the rate the lender typed, because a flat rate understates the true cost.

## Messages

Agreement messages travel on the same path as Chirp's text messages: up to 128 bytes, plus a CRC-16, carried by ggwave (see [protocol.md](protocol.md)).

- **Byte 0** is `0xF5`. It never occurs in valid UTF-8, so a text message can't be mistaken for an agreement message.
- **Byte 1** is the message type.
- All integers are big-endian.

### Terms message (type `0x01`): 31 bytes + names, 33–91 bytes

| Bytes | Field | Allowed values |
| --- | --- | --- |
| 0 | marker | `0xF5` |
| 1 | type | `0x01` |
| 2–9 | agreement ID | 8 random bytes |
| 10–13 | created at, Unix seconds | uint32, not 0 |
| 14–17 | amount lent, whole baht | 1–10,000,000 |
| 18 | number of instalments | 1–120 |
| 19–22 | amount per instalment, whole baht | 1–10,000,000 |
| 23–24 | days between instalments | 1–365 |
| 25–26 | first due date, days since 1970-01-01 (UTC) | 1–65,535 |
| 27–28 | late fee per late instalment, whole baht | 0–65,535 (0 = none) |
| 29 | lender name length L | 1–30 |
| 30 … 29+L | lender name, UTF-8 | |
| 30+L | borrower name length B | 1–30 |
| 31+L … | borrower name, UTF-8 | |

Names are trimmed and NFC-normalised before encoding, and may not contain control characters.

Decoding rejects anything the encoder wouldn't produce:
- a wrong marker or type
- a total length that doesn't match the two name lengths
- out-of-range values
- invalid UTF-8
- names that aren't already trimmed and NFC

So every agreement has exactly one valid byte encoding (`src/agreement/record.ts`).

### Signature message (type `0x02` borrower, `0x03` lender): 114 bytes

| Bytes | Field |
| --- | --- |
| 0 | `0xF5` |
| 1 | type: `0x02` borrower, `0x03` lender |
| 2–17 | first 16 bytes of termsHash |
| 18–49 | signer's Ed25519 public key |
| 50–113 | Ed25519 signature |

### Airtime

These are times at ggwave's audible normal protocol, measured from the encoder:

| Message | Airtime |
| --- | --- |
| Terms, shortest (33 bytes) | 4.3 s |
| Terms, typical (60 bytes) | 6.6 s |
| Terms, longest (91 bytes) | 9.3 s |
| Signature (114 bytes) | 11.4 s |

The screen shows a progress bar while a phone chirps.

## Hashes, match code and signatures

- **termsHash** = SHA-256 of the complete terms message.
- **Match code** = the first 4 bytes of termsHash as a uint32, mod 1,000,000, zero-padded and shown as `482 913`. Two phones show the same code only if they hold the same terms, byte for byte.
- **Signed bytes:** ASCII `chirp-agreement-v1` + the type byte (`0x02` or `0x03`) + termsHash (32 bytes).
  - The lender (`0x03`) also appends the borrower's public key (32 bytes), so the lender's signature binds this particular borrower.
  - Because the type byte is signed, a borrower's signature can't be passed off as the lender's, or the other way round.
- **Algorithm:** Ed25519 from `@noble/curves` (pure JavaScript, MIT), with strict RFC 8032 verification (`zip215: false`). SHA-256 comes from `@noble/hashes`. Signing works the same in every phone browser, including over plain HTTP, where WebCrypto isn't available.

### Keys (demo-grade)

- **Creation:** each phone makes an Ed25519 key pair on first use.
- **Storage:** the 32-byte secret is kept in localStorage under `chirp.key.v1`, in plain text. Anyone with the unlocked phone and its browser could read it, and clearing site data loses it. That's fine for a demo, not for real money.
- **No identity check:** keys aren't linked to anyone's identity. The app shows "This phone: ab12 cd34" (the first 4 bytes of the public key), so two people standing together can see which key belongs to whom.

## Signed records

A record is the text `CHIRP1:` followed by base64url (no padding) of:

```
terms message (33–91) + borrower public key (32) + borrower signature (64)
                      + lender public key (32)   + lender signature (64)
```

That's 225–283 bytes, or 307–385 characters. The terms message's length follows from its own name-length bytes.

A record is **valid** only if all of these hold:
1. it parses, and the terms message decodes canonically
2. the borrower and lender keys differ
3. the borrower's signature verifies over the terms
4. the lender's signature verifies over the terms plus the borrower's key

`verifySignedAgreement` returns the reason in Thai and English when any of these fails.

**The downloaded file** (`chirp-agreement-YYYY-MM-DD-<borrower>.json`) is JSON that a person can read: a plain summary, the people, the amounts in baht, every payment date in Thai and English, the match code, how to check it, and the record line itself. **Check a record** reads either this file or an older one, because it only looks at the record line. The check shows whether the record is genuine and unchanged. It doesn't prove who the people really are. Changing any byte of the terms makes the borrower's signature fail. Swapping or replacing a signature or key makes one of the checks fail.

## The handshake

`src/agreement/handshake.ts` is a pure state machine with no sound or timers: `step(state, event)` returns the next state, the messages to chirp, and notices. The same code runs on the phones and in the simulator tests.

- **Lender:** draft → terms-sent (waiting for the borrower) → agreed
- **Borrower:** waiting-for-terms → review → waiting-for-lender → agreed
- **Either:** mismatch (with a reason) → start over

Rules:
- **Text is ignored.** A payload that doesn't start with `0xF5` is a normal text message, not for the handshake.
- **Our own messages are ignored:** the terms we sent, and signatures made with our key. With the microphone open, a phone hears itself.
- **Exact duplicates are ignored**, with two exceptions:
  - An agreed lender who hears the borrower's signature again re-sends its own signature automatically, because the borrower missed it.
  - A borrower waiting for the lender who hears the same terms again is told to tap **Send again**, because the lender may have missed their signature.
- **Mismatches stop the handshake.** A signature whose fingerprint doesn't match our terms gives "These terms don't match". A signature that fails verification gives "Signature check failed". Nothing partial is ever shown as agreed.
- **Other agreements are ignored.** Terms for a different agreement while reviewing or waiting are ignored, with a notice.
- **Send again** re-chirps this phone's last message, and is always safe.

## Sound on phones

- **Half-duplex.** A phone closes the microphone before it chirps, waits a moment, chirps, then listens again.
  - Phones play sound quietly, or through the earpiece, while the microphone is open, so a phone never chirps with its microphone open unless it has to.
  - The one exception: if restarting the microphone after a chirp brings up the permission prompt again, which some iPhones do, the phone keeps the microphone open for the rest of that visit and relies on the handshake ignoring its own messages. The first start doesn't count, because it always prompts. The choice isn't remembered between visits.
  - The microphone's audio context is started by a tap (**Start listening**, **Send to borrower**, **Sign**) and kept running, so listening again after a chirp needs no extra tap. If a phone still needs one, **Tap to keep listening** appears.
- **Playback.** Phones only let audio start after a tap. Chirp unlocks one audio context when **Send to borrower** or **Sign** is pressed, and reuses it for automatic replies. If playback is still blocked, **Tap to send** appears.
- **The microphone.** It's used only while an agreement screen is listening. The borrower's screen explains why before asking for it. Audio is processed on the phone and never uploaded.
- **Band.** Both phones must use the same band. It's set in the **Sound test** section, and the default audible band is the most reliable.

## The AI step (optional)

The lender can describe the deal instead of typing every field. The browser sends the typed text, or a short recording (at most 30 s), to `POST /api/extract-terms` on the app's own server (`server/extract-terms.ts`). The server calls OpenAI's API:

- **Speech to text:** `gpt-transcribe` (override with `OPENAI_TRANSCRIBE_MODEL`), with Thai and English language hints.
- **Terms extraction:** Structured Outputs with a strict JSON schema of the form's own fields (names, amount, rate and its unit, how long to repay, how often, first payment date, late fee), plus `unsure`, the fields the model had to guess. The form then works out the payments. The model is `gpt-6.2-sol` (override with `OPENAI_EXTRACT_MODEL`).
  - The instructions include today's date in Asia/Bangkok, so "next Friday" or "สิ้นเดือนหน้า" (end of next month) become real dates.
  - The model is told to extract only what was said, never invent values, and treat Thai number words as numbers.
  - Values outside the record's limits are dropped and marked unsure.

Error handling:
- **Timeout:** after about 30 s the server answers with a clear message, and the lender fills in the form by hand.
- **Missing key:** without `OPENAI_API_KEY` the endpoint says the AI isn't set up, and the form still works by hand.
- **Key safety:** the key is read only on the server. It's never sent to the browser or logged, and API error text, which can echo part of the key, is never passed on.

**The recording and the terms text are sent to OpenAI's API.** Nothing is chirped until the lender has checked the form and held **Send to borrower**.

## Testing

### Automated

`npm test` covers:
- **Record and crypto:** the byte layout; every out-of-range field; canonical names; corruption; tampered terms; role swaps; wrong keys; records.
- **Handshake:** every rule.
- **Simulator:** two state machines exchange all three messages through ggwave audio with noise, echo and clock drift, plus a lost-signature recovery. Both end with identical records.
- **AI handler:** a mocked OpenAI client (good result, API error, timeout, missing key). `npm test` never calls the real API.

The **Simulate agreement on this phone** button runs the same simulator path in the browser.

### In a browser (28 Nov 2026)

These ran in desktop Chrome (headless, phone-sized viewport) with Chrome's fake microphone:
- **Borrower:** decoded real ggwave audio of a terms message, showed the match code and red flags, signed with hold-to-sign, decoded the lender's signature from audio, and showed Agreed with the right key labels.
- **Lender:** filled the example, held Send, then received a borrower signature (injected through the dev-server test hook). It signed back automatically, showed Agreed, and re-sent when it heard the borrower's signature again.
- **After Agreed:** the QR code and the Download and Copy buttons appeared. The agreement was saved under **My agreements** and reopened from there.
- **Check a record:** a valid record showed "Both signatures valid". With one character changed it failed with a reason.
- **The live site:** https://tsin-codex.vercel.app passed the Sound test and **Simulate agreement**.
- **AI endpoint:** one real request in English and one in Thai returned correct terms and dates in about 5.5 s each. After the form changed to rate and schedule fields, a Thai request ("…ยืมห้าพันบาท ดอกร้อยละสองต่อเดือน ผ่อนทุกอาทิตย์ สิบอาทิตย์…") returned ฿5,000, 2% per month, weekly, 10 weeks.
- **Microphone during chirps:** with the first microphone request delayed 2.5 s like a real permission prompt, the borrower's phone closed its microphone while chirping its signature, reopened it afterwards, and reached Agreed. The lender's automatic reply was also sent with the microphone closed.
- **New form and practice run:** "Try an example" filled the rate and schedule form, and the summary card showed the payments, the interest and the real yearly cost. The lender flow reached Agreed. The practice run filled all five steps.

### On real phones

| Date | Phones and browsers | What happened |
| --- | --- | --- |
| 28 Nov 2026 | iPhones, Safari (models and iOS versions not recorded) | The terms reached the borrower, but the lender never recognised the borrower's signature, even after Send again. **Cause:** the first permission prompt made the app keep the microphone open while chirping, which plays sound quietly on phones. Fixed in #37 (the microphone now closes before every chirp). |

Not yet re-tested on real phones after #37, or with the new form, chime, haptic and success panel (#46–#53). For each run, add a row with:
- the phone models, iOS or Android version, and browser
- the distance between the phones
- whether the agreement completed
- on iPhone, whether each of these was observed: the chime (silent switch on and off), the haptic on Sign release, the haptic at Agreed, and the haptic on Done

Only record what was actually observed. See [TESTING.md](TESTING.md).
