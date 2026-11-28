# Testing Chirp

## Start the app and run checks

From the repository root, using Node.js 22.12 or newer:

```sh
npm install
npm run dev
npm test
npm run build
```

Open the Vite URL printed by `npm run dev`. The top bar should say **Decoder: ggwave**. Both laptops must show the same label.

The automated tests cover:
- the message rules and checksum
- the frequency shifter (no mirror images, rejection of sound outside the band, any chunk size)
- every frequency band from audible to near-ultrasound, including that a receiver on another band hears nothing
- decoding at every frame alignment (two decoders cover ggwave's alignment misses)
- ggwave encoding and decoding with every audible protocol, UTF-8, and the 128-byte limit
- several messages in one session, and arbitrary audio chunk sizes (ggwave itself needs exact 1024-sample frames)
- 44.1 kHz capture, resampled to 48 kHz
- releasing ggwave instances
- decoding through the measured MacBook room response, including a speaker limiter turning the sound down, strong echo, and deep frequency notches


## Simulator check

The simulator sends a message through the same ggwave encoder and streaming receiver used for live audio.

Every run includes these impairments:
- a late start
- a +120 ppm clock difference
- an 8 dB loudness drop during the message

On top of those, you control two sliders:
- **Channel noise** adds random noise.
- **Room echo** adds reflections. "Strong" makes the echo louder than the direct sound.

1. Type a message and run the simulation at several noise and echo settings. The decoded text should match exactly.
2. Try a 128-byte UTF-8 message, which should be accepted, and a longer one, which should be rejected before transmission.

The simulator checks the protocol and decoder; it can't show how a particular speaker and microphone behave.

## Two-phone agreement check

1. Open the app over HTTPS on both phones: https://tsin-codex.vercel.app, or `npm run dev:https` (see the README). Turn the volume up, and keep both phones on the default **Audible** band.
2. **Lender:** tap **Lend money**. Fill in the form, or describe the deal and let the AI fill it in; check every field. Hold **Send to borrower**.
3. **Borrower:** tap **Receive an agreement**, then **Start listening**, before the lender sends. Hold the phones about 30–50 cm apart.
4. Check that both phones show the same match code. On the borrower's phone, read the agreement and the red flags, then hold **Sign**.
5. Both phones should show **Agreed**, with the same key labels (lender and borrower). Export the record on one phone, open **Check a record**, and check it. Change one character of the record and check it again: it must fail.
6. Note both phone models, the browsers and versions, the distance, the number of tries, and anything that went wrong. Add them to the real-phone section of [agreement.md](agreement.md).

If a step stalls, the listening phone shows what it heard: too faint, a missed start, not Chirp, and so on. **Send again** re-chirps the last message and is always safe.

To try the exchange without a second phone, use **Simulate agreement on this phone**.

## Two-laptop acoustic check

1. On each laptop, pull the latest code and start the app:

   ```sh
   git pull
   npm install
   npm run dev
   ```

   Open the localhost URL printed on that laptop and confirm both laptops show the same decoder label (**Decoder: ggwave**). Using localhost on each laptop keeps microphone access in a secure browser context.
2. Put the laptops close together, about 5–30 cm apart, at a moderate volume.
3. On the receiver, press **Start listening** and allow the microphone. On the other laptop, send a message.
4. The message appears on the receiver within about half a second of the sound ending. You don't need to press **Stop**, and you can keep sending more messages while it listens.
5. Repeat with short and long messages, then vary distance, volume, and orientation one at a time.
6. Note the laptop models, browser and version, distance, volume, number of attempts, and the outcome, including any error text.

Only one device should transmit at a time. ggwave can't separate overlapping transmissions, including those from other ggwave apps nearby.

Browser audio processing (echo cancellation, noise suppression, automatic gain control) can change the signal. The receiver asks for these to be turned off and warns if the browser keeps any of them on. Don't claim support for a device and browser pair that hasn't been tested.

### Ultrasound, and finding where it stops working

Both laptops must use the same **Frequency band**. The band is locked while listening, so press **Stop** before changing it. The one exception: a receiver on **Audible** also hears the **Ultrasound** preset.

1. On both laptops, press **Ultrasound** (tones 15.0–19.3 kHz). Start listening on one and send a short message from the other. Repeat three times.
2. Move the **Band start** slider up on both laptops, for example 0.5 kHz at a time. The label shows the exact tone range. At each step, send the same short message three times and note how many arrive.
3. The highest band where all three arrive is that pair's limit at that distance. Repeat at a few distances and volumes. Speakers and microphones weaken quickly above about 16 kHz: on a MacBook Air, 19 kHz arrived about 43 dB weaker than 4 kHz.
4. To compare with audible sound, press **Audible** on both laptops and repeat.

Keep the volume moderate. High-frequency tones can be unpleasant even when they are hard to hear, and small speakers have limits. Some people, especially younger ones, can hear 15–17 kHz.

### When a message doesn't arrive

While listening, the receiver card shows **Picking up a signal…** when there is sound in the band, how far it is above the room's noise, and whether it sounds like Chirp. If the sound ends without a message, the card says why, with numbers. For example: *Chirp tones too faint: heard for 3.7 s, but only 11 dB above the room's noise; decoding needs about 12 dB*. It might instead say the opening was missed, the sound wasn't Chirp, or strong tones didn't decode. [The protocol notes](protocol.md#signal-feedback) list every verdict.
- **Nothing reported at all:** the tones aren't reaching the microphone. Check the volume, distance, and that both laptops use the same band.
- **Too faint or borderline:** move closer, raise the volume, or move both laptops to a lower band. In a noisy room, a band around 11–13 kHz holds up much better than **Ultrasound**, because laptop speakers and microphones are far weaker above 15 kHz.

### When a message fails: save the recording

On the receiving laptop, open the app with `?save-captures` added to the address, for example `http://127.0.0.1:5173/?save-captures`. Repeat the test and press **Stop**. The dev server saves what the microphone heard to `captures/<time>-receiver.wav` in that laptop's checkout. That folder is ignored by git.

To see what the decoder made of it:

```sh
node scripts/run.mjs scripts/decode-capture.ts captures/<file>.wav
```

It lists each decoded message, or the error for a message that was heard but rejected, such as a failed checksum.

Capture saving only works on the local dev server, never in a production build.

## Speaker-to-microphone loopback (one laptop)

These tools measure a single device's own speaker and microphone. They are expected to play loud tones.

- **Browser:** on the dev server, open `/loopback.html` and press **Run loopback test**. It plays a frequency sweep and test messages while recording, then saves both to `captures/`.
- **macOS command line:** build the native recorder once, then generate and play a test signal:

  ```sh
  swiftc -O scripts/loopback-recorder.swift -o /tmp/loopback-recorder
  node scripts/run.mjs scripts/make-test-signal.ts captures/test-played.wav sweep,hello,medium,long 48000 audible-normal 80
  /tmp/loopback-recorder captures/test-played.wav captures/test-captured.wav
  node scripts/run.mjs scripts/decode-capture.ts captures/test-captured.wav captures/test-played.wav
  python3 scripts/analyze_loopback.py captures/test-played.wav captures/test-captured.wav
  ```

  `make-test-signal.ts` takes the plan, sample rate, ggwave protocol, and volume; the plan step `sweep-high` measures up to about 22 kHz. `decode-capture.ts` with the played file reports which of the expected messages were decoded.

  `analyze_loopback.py` needs numpy. It reports:
  - latency
  - clipping
  - frequency response
  - echo decay
  - background noise

## References

- [Web Audio API](https://www.w3.org/TR/webaudio/)
- [Media Capture and Streams](https://www.w3.org/TR/mediacapture-streams/)
- [Near-ultrasonic smartphone communication study](https://ecasp.ece.iit.edu/publications/2012-present/2020-10.pdf) (research prototype; not a compatibility guarantee)
