//! `audio::Lin`: streaming linear resampler between device rates and the 16 kHz wire rate.
//! Device callbacks deliver arbitrary chunk sizes, so output must not depend on chunking.

use labcore::audio::{Lin, RATE};

fn run(step: f64, input: &[f32], chunks: &[usize]) -> Vec<f32> {
    let mut l = Lin::new(step);
    let mut out = Vec::new();
    let mut i = 0;
    let mut k = 0;
    while i < input.len() {
        let n = chunks[k % chunks.len()].min(input.len() - i);
        l.push(&input[i..i + n], &mut out);
        i += n;
        k += 1;
    }
    out
}

fn sine(n: usize, rate: f64) -> Vec<f32> {
    (0..n).map(|i| (i as f64 * 440.0 * std::f64::consts::TAU / rate).sin() as f32 * 0.8).collect()
}

#[test]
fn chunking_does_not_change_output() {
    for (from, to) in [(48_000u32, RATE), (44_100, RATE), (RATE, 48_000), (RATE, 44_100), (RATE, RATE)] {
        let step = from as f64 / to as f64;
        let input = sine(from as usize / 2, from as f64);
        let whole = run(step, &input, &[input.len()]);
        for chunks in [&[480usize][..], &[1], &[7, 333, 1, 1024], &[441]] {
            let got = run(step, &input, chunks);
            // float rounding of the fractional position may move the very last sample across the chunk end
            assert!(got.len().abs_diff(whole.len()) <= 1, "{from}->{to} chunks {chunks:?}: {} vs {}", got.len(), whole.len());
            for (i, (a, b)) in got.iter().zip(&whole).enumerate() {
                assert!((a - b).abs() < 1e-4,"{from}->{to} chunks {chunks:?} sample {i}: {a} vs {b}");
            }
        }
    }
}

#[test]
fn output_length_tracks_rate_ratio_without_drift() {
    for (from, to) in [(48_000u32, RATE), (44_100, RATE), (RATE, 48_000), (RATE, 44_100), (22_050, RATE)] {
        let step = from as f64 / to as f64;
        let secs = 10;
        let input = vec![0.25f32; from as usize * secs];
        let out = run(step, &input, &[from as usize / 100]); // 10 ms device buffers
        let want = to as usize * secs;
        assert!(out.len().abs_diff(want) <= 1, "{from}->{to}: {} samples, want {want}", out.len());
    }
}

#[test]
fn identity_rate_passes_samples_through() {
    let input: Vec<f32> = (0..100).map(|i| i as f32 / 100.0).collect();
    let out = run(1.0, &input, &[16]);
    assert_eq!(out.len(), input.len());
    // at most a one-sample delay, never altered values
    let delayed = out[1..] == input[..99];
    assert!(out == input || delayed, "{out:?}");
}

#[test]
fn steady_signal_stays_steady_and_in_range() {
    for step in [3.0, 48_000.0 / 44_100.0, 1.0 / 3.0, 0.367] {
        let out = run(step, &vec![-0.5f32; 5000], &[480]);
        assert!(out[5..].iter().all(|s| (s + 0.5).abs() < 1e-6), "step {step}");
        let s = sine(5000, 48_000.0);
        let out = run(step, &s, &[480]);
        assert!(out.iter().all(|x| x.abs() <= 0.8 + 1e-6), "linear interpolation never overshoots");
    }
}

#[test]
fn empty_chunks_are_harmless() {
    let mut l = Lin::new(3.0);
    let mut out = Vec::new();
    l.push(&[], &mut out);
    assert!(out.is_empty());
    l.push(&[0.1; 30], &mut out);
    l.push(&[], &mut out);
    l.push(&[0.1; 30], &mut out);
    assert_eq!(out.len(), 20);
}
