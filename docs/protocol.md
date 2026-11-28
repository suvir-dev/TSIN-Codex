# Chirp wire protocol (ggwave)

[ggwave](https://github.com/ggerganov/ggwave) (npm `ggwave` 0.4.0, MIT) turns messages into sound and back. The top bar shows **Decoder: ggwave**.

## Payload

Chirp passes ggwave this payload:

| Bytes | Value |
| --- | --- |
| 1–128 | UTF-8 message text |
| 2 | CRC-16/CCITT-FALSE of the text (polynomial `0x1021`, initial value `0xFFFF`, no reflection), most-significant byte first |

ggwave adds its own start and end markers, length field, and Reed–Solomon error correction. Reed–Solomon can still return the wrong bytes when a transmission is damaged beyond repair: on a real MacBook speaker-to-microphone recording it returned bytes that were not "hello". So the receiver shows a message only when its CRC-16 matches and the text is valid UTF-8.

The checksum means the official ggwave apps (Waver, the ggwave web demo) can't exchange messages with Chirp cleanly. Chirp rejects their plain-text messages, and they show Chirp's two checksum bytes as stray characters.

## Sound

| Setting | Value |
| --- | --- |
| Protocol | ggwave **audible normal** (receivers detect every ggwave protocol automatically) |
| Band | About 1.9–6.2 kHz, with several tones sounding at once |
| Volume | ggwave volume 80 (peak amplitude about 0.78) |
| Rendering | 48 kHz; Web Audio resamples to the device rate on playback |
| Padding | 100 ms of silence before and after |

Airtime with audible normal, padding included:

| Message | Time |
| --- | ---: |
| "hello" (5 bytes) | about 1.7 s |
| 71 bytes | about 7.4 s |
| 128 bytes | about 12.6 s |

Audible fast and fastest are quicker (5.2 s and 3.1 s for 71 bytes) but were less robust in testing.

## Frequency bands (including ultrasound)

The page has a **Frequency band** control. Sending, listening, and the simulator all use it.
- **Range:** a band can start anywhere from 1.875 kHz to 17.5 kHz. Starts snap to ggwave's 46.875 Hz frequency grid.
- **Width:** every band is 4.3125 kHz wide, so the highest band covers 17.5–21.8 kHz.
- **Presets:** **Audible** (1.875–6.19 kHz, ggwave's standard band) and **Ultrasound** (15.0–19.3 kHz, ggwave's own ultrasound band).
- **Matching:** both devices must use the same band. The one exception: an Audible receiver also hears messages sent on the Ultrasound preset, because ggwave recognises its own ultrasound band natively.

ggwave's npm package can't move its tones, so Chirp frequency-shifts them:
- **Sending:** the audible waveform is shifted up to the chosen band.
- **Receiving:** everything outside the chosen band (±700 Hz) is filtered out, the band is shifted back down to 1.875–6.19 kHz, and ggwave decodes it.

The shifter (`src/lib/shift.ts`) is single-sideband. A 255-tap complex FIR band-pass (Blackman-windowed, roughly 1 kHz transition at 48 kHz) keeps only the positive-frequency band, and a complex oscillator moves it. So it creates no mirror images, and sound outside the band is suppressed by more than 60 dB. Only the audible ggwave protocols can be moved.

The browser captures at 48 kHz, so tones up to about 21.8 kHz are representable. Whether they arrive depends on the speaker and microphone. On a MacBook Air (M5), the speaker-to-microphone level relative to 4 kHz was:

| Frequency | 15 kHz | 16 kHz | 17 kHz | 18 kHz | 19 kHz | 20 kHz | 21 kHz |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Level vs 4 kHz | −10 dB | −20 dB | −33 dB | −37 dB | −43 dB | −50 dB | −62 dB |

ggwave's ultrasound band still decoded 8 out of 8 messages there. The slider exists to find where a particular pair of devices stops working.

## Receiver

ggwave has two quirks the wrapper in `src/lib/wave.ts` handles:
- **Frame size:** `decode()` must be fed whole 1024-sample frames at 48 kHz. Partial frames silently corrupt its state, so later messages are lost. Other sample rates decode unreliably.
- **Copying results:** `encode()` and `decode()` return views of WebAssembly memory that the next call overwrites, so the wrapper copies each result straight away.

Even on clean audio, a single ggwave decoder misses some messages at particular frame alignments. In one test it missed 4 of 64 start offsets, spaced 256 samples apart.

So the receiver:
1. Asks the browser to capture at 48 kHz, and resamples to 48 kHz itself (linear interpolation) if the browser can't.
2. For a band other than Audible, filters to that band and shifts it down.
3. Feeds **two** ggwave decoders exact 1024-sample frames, the second offset by 128 samples. If both decode the same message within half a second, it's shown once. A checksum failure from one decoder is held for half a second in case the other succeeds.
4. Copies each decoded payload, checks the CRC-16 and UTF-8, and reports the message while listening continues.

### Signal feedback

While listening, the receiver also analyses the listening band once per 1024-sample frame with an FFT (`src/lib/signal.ts`). Sound outside the band, such as talking while listening on a high band, doesn't count. Each frame gives two numbers:
- **Level:** the band's loudness, compared with the room's background. The first half-second of real sound sets the background; the start-up silence a microphone produces is ignored. The background then follows the room slowly while nothing is arriving.
- **Tonality:** the share of the band's power in its strongest few bins. Chirp's tones score 0.9–1.0; noise, music and voices score about 0.5–0.65. A frame counts as Chirp-like at 0.75 or more.

A sound starts when the band is 9 dB above the background for 250 ms, or 3 dB above it while Chirp-like, which catches faint tones. The card shows **Picking up a signal…** with the live margin above the background and, after about a second, whether it sounds like Chirp. ggwave opens every message with a marker that isn't tonal, so it doesn't judge sooner.

If the sound ends without a message, the receiver waits 1.5 s for the decoder, then reports one verdict with its measurements:

| Verdict | When | Suggested fix |
| --- | --- | --- |
| Not Chirp | Under 40% of the sound was Chirp-like | None needed, unless someone was sending |
| Damaged | The decoder rejected it, such as a checksum failure | Send again, closer or somewhere quieter |
| Partial | Tones were already playing when listening started, were still playing when it stopped, or were shorter than the shortest message (1.45 s) | Start listening first; keep listening until the send finishes |
| Too faint | Under 12 dB above the background | Move closer, raise the volume, or use a lower band |
| Borderline | 12–20 dB | A little closer or louder |
| Strong but undecoded | 20 dB or more | Check both laptops use the same band; reduce echo, distortion or interruptions |

These thresholds come from running ggwave transmissions, noise and a synthetic voice through the receiver. In the same tests ggwave decoded tones too faint for this detector to notice, so when nothing is reported at all, the tones most likely aren't reaching the microphone. Sounds shorter than 600 ms are ignored, and loud sound lasting over 20 s becomes the new background.

ggwave allows four instances at a time. A listening session or simulation uses two and frees them when it ends; sending uses one only while encoding.

## Failure behavior

`ProtocolError.code` distinguishes these failures:
- empty or oversized messages
- invalid UTF-8
- `checksum-mismatch` (heard but damaged; not shown)
- `frame-not-found`
- an invalid sample rate or profile
- `codec-unavailable` (ggwave failed to load or ran out of instances)

## Measurements

These are speaker-to-microphone loopback recordings on a MacBook Air (M5) at full system volume, decoded with the receiver in `src/lib/wave.ts` (`scripts/decode-capture.ts`):

- **Clean recordings:** all 12 messages (four per protocol: normal, fast, fastest) decoded with the checksum in place. Without the checksum, one earlier fastest recording decoded to the wrong bytes.
- **Stress tests**, adding noise, echo, clipping, or notches to the real recordings:

| Added to the real recording | ggwave audible normal | ggwave audible fast |
| --- | --- | --- |
| White noise equal to the message's level | 11/20 decoded | 3/20 |
| Echo 3 dB louder than the direct sound | 4/4 | 1/4 |
| Echo 6 dB louder | 2/4 | 0/4 |
| Hard clipping, 30× overdrive | 3/4 | 0/4 |
| Six tones notched by 30 dB | 4/4 | 2/4 |
| ±300 ppm clock drift | 4/4 | 4/4 |

ggwave produced no false message from 60 s of noise or 60 s of sweeping tones.

In short: ggwave sends 71 bytes in 7.4 s and is reliable in clean conditions, but strong noise, echo, and clipping cause failures, and the fast protocol is less robust than normal. A two-laptop test is still needed.
