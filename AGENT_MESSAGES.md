# Handoff notes

## 28 Nov 2026, lead

**Branch:** `main`. **Round:** interest rate, payment schedule, signed confirmation, record file, My agreements, practice run.

**Merged this round:**
- **#37 (lead):** the microphone now closes before every chirp. A real two-phone test had found that the lender never heard the borrower's signature.
- **#46, #50, #53 (lead, issue #43):** the agreed confirmation waits for the last chirp; a full-screen green success panel; chirps use the iPhone playback session; the AI fills the new rate and schedule fields; `celebrate()` at agreed; `hapticTap()` on Sign release and Done.
- **#47 (dev-1, issue #38):** interest rate and automatic payment schedule (`schedule.ts`). The record and protocol are unchanged.
- **#48 (dev-1, issue #39):** the success chime, vibration, iPhone switch haptic, and playback audio session.
- **#49 (dev-1, issue #41):** My agreements cards, search, filter, and in-page delete confirm.
- **#51 (dev-1, issue #42) and #52 (lead, issue #44):** the practice run without sound, in place of the old simulate screen.

**Checks run:**
- `npm test` and `npm run build`
- headless Chrome at phone size: the borrower flow by real decoded audio, the lender flow, the practice run
- one real AI request in Thai with the new fields

- **#54 (dev-1, issue #40):** a readable record file, and Check a record with plain green and red results.
- **#55 (lead, issue #45):** these docs, and a plain-words failure message in place of a technical one.

**Open:**
- dev-1 follow-up: hide the empty box left at the bottom of the practice run.

**Next action:**
- Re-test on two real phones (iPhone Safari first). Record the models, iOS versions, and which of the chime and haptics were observed in `docs/agreement.md`.
- Get a native speaker to check the Thai strings listed in each PR.
