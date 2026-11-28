"""Offline analysis of a loopback recording: latency, clipping, frequency response, echo, noise."""
import json, sys
import numpy as np

def read_wav(path):
    import wave, struct
    data = open(path, 'rb').read()
    assert data[:4] == b'RIFF'
    off = 12; fmt = None
    while off < len(data):
        cid = data[off:off+4]; size = int.from_bytes(data[off+4:off+8], 'little'); body = off + 8
        if cid == b'fmt ':
            fmt = int.from_bytes(data[body:body+2], 'little'); ch = int.from_bytes(data[body+2:body+4], 'little')
            sr = int.from_bytes(data[body+4:body+8], 'little'); bits = int.from_bytes(data[body+14:body+16], 'little')
        elif cid == b'data':
            raw = data[body:body+size]
            x = np.frombuffer(raw, dtype='<f4' if fmt == 3 else '<i2').astype(np.float64)
            if fmt != 3: x /= 32768
            return sr, x[::ch] if ch > 1 else x
        off = body + size + (size % 2)

played_path, captured_path = sys.argv[1], sys.argv[2]
manifest = json.load(open(played_path.replace('.wav', '.json')))
sr, p = read_wav(played_path)
sr2, c = read_wav(captured_path)
assert sr == sr2, (sr, sr2)
print(f"sample rate {sr}, played {len(p)/sr:.2f}s, captured {len(c)/sr:.2f}s")
print(f"capture peak {np.abs(c).max():.3f}, samples |x|>0.98: {(np.abs(c) > 0.98).sum()} ({100*(np.abs(c) > 0.98).mean():.3f}%)")

# Latency via cross-correlation of the full signals (FFT).
n = 1 << int(np.ceil(np.log2(len(p) + len(c))))
xc = np.fft.irfft(np.fft.rfft(c, n) * np.conj(np.fft.rfft(p, n)), n)
lag = int(np.argmax(np.abs(xc[:len(c)])))
print(f"latency (capture index of played sample 0): {lag} samples = {1000*lag/sr:.1f} ms")

seg = {s['name'] + (str(i)): s for i, s in enumerate(manifest['segments'])}
sweep = next(s for s in manifest['segments'] if s['name'] == 'sweep')
s0, sl = sweep['start'], sweep['length']
ref = p[s0:s0+sl]
win = c[lag + s0: lag + s0 + sl + int(0.9*sr)]
N = 1 << int(np.ceil(np.log2(len(win) + sl)))
R = np.fft.rfft(ref, N); W = np.fft.rfft(win, N)
freqs = np.fft.rfftfreq(N, 1/sr)
band = (freqs > 1000) & (freqs < 16000)
H = np.zeros_like(W); eps = 1e-3 * np.max(np.abs(R[band]))
H[band] = W[band] * np.conj(R[band]) / (np.abs(R[band])**2 + eps**2)
ir = np.fft.irfft(H, N)
peak_i = int(np.argmax(np.abs(ir[:int(0.2*sr)])))
print(f"impulse response main peak at {1000*peak_i/sr:.2f} ms after alignment")
e = ir**2
direct = e[max(0,peak_i-24):peak_i+48].sum()   # ~1.5 ms around the peak
late = e[peak_i+48:peak_i+int(0.5*sr)].sum()
print(f"direct-to-echo energy ratio: {10*np.log10(direct/late):.1f} dB")
# energy decay (Schroeder) from peak
tail = e[peak_i:peak_i+int(0.6*sr)]
sch = np.cumsum(tail[::-1])[::-1]; sch_db = 10*np.log10(sch/sch[0] + 1e-30)
for db in (-10, -20, -30):
    idx = np.argmax(sch_db < db)
    print(f"  decay reaches {db} dB after {1000*idx/sr:.1f} ms")
# Magnitude response (smoothed) in band
mag = 20*np.log10(np.abs(H) + 1e-12)
print("frequency response (dB, relative, 1/6-octave smoothed):")
ref_db = None
rows = []
for f in [2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 10500, 11000, 12000, 13000, 14000, 15000]:
    lo, hi = f / 2**(1/12), f * 2**(1/12)
    m = (freqs >= lo) & (freqs <= hi)
    v = 10*np.log10(np.mean(np.abs(H[m])**2))
    rows.append((f, v))
ref_db = max(v for _, v in rows)
print("  " + "  ".join(f"{f/1000:g}k:{v-ref_db:+.1f}" for f, v in rows))
# fine response between 7 and 13 kHz, 100 Hz resolution, unsmoothed variation
fine = []
for f in range(7000, 13001, 250):
    m = (freqs >= f-50) & (freqs <= f+50)
    fine.append(10*np.log10(np.mean(np.abs(H[m])**2)) - ref_db)
print("  7-13 kHz every 250 Hz:", " ".join(f"{v:+.0f}" for v in fine))

# Noise floor in the first silence (before anything plays) and its spectrum in bands
quiet = c[int(0.05*sr): lag + manifest['segments'][0]['length'] - int(0.05*sr)]
print(f"noise RMS {np.sqrt(np.mean(quiet**2)):.5f} ({20*np.log10(np.sqrt(np.mean(quiet**2))+1e-12):.1f} dBFS)")
Q = np.abs(np.fft.rfft(quiet * np.hanning(len(quiet))))**2
qf = np.fft.rfftfreq(len(quiet), 1/sr)
for lo, hi in [(0, 1000), (1000, 4000), (4000, 8000), (8000, 12000), (12000, 16000)]:
    m = (qf >= lo) & (qf < hi)
    print(f"  noise {lo}-{hi} Hz: {10*np.log10(Q[m].sum()+1e-30):.1f} dB (rel)")
# Signal level of the v2 frames
for s in manifest['segments']:
    if s['name'].startswith('v2'):
        a = c[lag + s['start']: lag + s['start'] + s['length']]
        print(f"{s['name']}: RMS {20*np.log10(np.sqrt(np.mean(a**2))):.1f} dBFS, peak {np.abs(a).max():.3f}, clipped {(np.abs(a)>0.98).mean()*100:.2f}%")
