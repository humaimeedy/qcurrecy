# Experiment specification

## Common protocol parameters

The default recipient count is \(J=2\); the implementation accepts
\(2\leq J\leq256\). For each token, \(M=\lceil\log_2J\rceil\) independent QT1
blocks contain \(N\) states each. Each verification decision applies the
detection, minimum-check, and error thresholds to every block. The configured
sizes are \(N\in\{128,512,2048,8192\}\).

## E1: circuit calibration

Twelve single-qubit circuits cover both BB84 preparation bases, both bits, and
Z, X, or Breidbart measurement. Each circuit uses 20,000 shots under ideal,
moderate, and stressed Aer profiles.

## E2: two-recipient correctness and token size

The preserved baseline evaluates honest, Breidbart, and random strategies at
\(J=2\) for every configured \(N\). It uses 4,000 trials except at \(N=8192\),
which uses 1,500. The per-block `n_min` values are 33, 162, 707, and 2,951,
derived from a maximum honest check-set shortfall probability of 0.001.

## E3: multi-recipient security

The new grid evaluates \(J\in\{2,3,5,7\}\) at every configured \(N\) under
moderate noise and honest, Breidbart, and random strategies. Each immutable
Stage-I transcript is checked at all \(J\) labels. The outputs report:

- intended-recipient acceptance;
- wrong-label acceptance over all \(J-1\) alternatives;
- any wrong-label acceptance per trial;
- any conflicting trial in which at least two labels accept;
- every recipient-pair conflict rate, including label Hamming distance; and
- Wilson 95% intervals for intended and conflicting acceptance.

Zero observed conflicting-acceptance events retain a positive finite-sample
upper endpoint and do not instantiate a protocol-level unforgeability
parameter.

## E4: noise, loss, and threshold sensitivity

The preserved experiment reports honest error under three Aer profiles, abort
behavior as detection probability changes, and the robustness-security
trade-off for error thresholds from 0 to 0.20.

## E5: local performance and resource scaling

The original direct-verification benchmark uses 1,000 repetitions per \(N\) at
\(J=2\). The multi-recipient benchmark adds 100 repetitions for every
\((J,N)\) pair and reports:

- total prepared states \(MN\);
- one-byte routing-instruction size;
- measured holder transcript bytes;
- preparation median and p95 time; and
- selected-recipient verification median, p95, and throughput.

These are local software measurements. They exclude physical quantum
distribution, persistence, signing, and wide-area communication.

## E6: controlled local-versus-online API comparison

FastAPI is exercised through an in-process ASGI transport. Stage I fixes the
transcript. Stage II sends the one-byte blind routing vector to the QPS, which
accepts one instruction. The timed local endpoint begins after routing and has
no injected remote delay. The comparator executes the same decision after a
controlled 0, 10, 25, 50, or 100 ms round trip. This isolates post-routing local
verification rather than end-to-end settlement latency.

## E7: Solidity lifecycle and security tests

Seventeen Hardhat tests cover reserve conservation, activation, replay,
five-recipient label mapping, one-of-five settlement, label/address
substitution, per-block evidence thresholds, token-specific eligibility,
recipient signature binding, signed presentation time, expiry, future-effective
revocation, delayed release, and the 256-recipient policy limit.

The gas benchmark executes \(J=\{2,3,5,7\}\) at \(N=2048\). Contract execution
uses a local Hardhat chain; gas is reported separately from monetary fees.

## E8: connected FastAPI-to-Hardhat run

The independent end-to-end script prepares \(J=5\), \(M=3\), and \(N=2048\);
selects label 3 only after preparation; submits the blind routing vector; applies
per-block local verification; signs the label/address-bound EIP-712 certificate;
redeems once on Hardhat; checks that labels 0, 1, 2, and 4 fail; and verifies the
reserve invariant.

The dashboard executes the same component chain in two visible stages against a
persistent localhost Hardhat node. Preparation leaves the recipient unselected;
the second stage becomes available only after an explicit post-preparation
choice. Its single-presentation panel reports bit mismatches and QBER, while
conflicting-acceptance events remain a separate multi-presentation experiment.

## E9: optional IBM hardware spot-check

Six circuits with 1,024 shots each compare deterministic matched-basis
measurements and Breidbart distributions. The saved completed job ran on
`ibm_marrakesh`: the four matched-basis circuits produced 4,080 correct outcomes
in 4,096 shots (99.609%), and the two Breidbart circuits produced 1,724 expected
outcomes in 2,048 shots (84.180%). Saved job metrics report four QPU charge
seconds. This primitive check is separate from the local multi-recipient grid.
