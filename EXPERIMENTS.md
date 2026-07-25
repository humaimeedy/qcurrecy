# Experiment specification

## E1: circuit calibration

Twelve single-qubit circuits cover both BB84 preparation bases, both preparation bits, and Z, X, or Breidbart measurement. Each circuit uses 20,000 shots under ideal, moderate, and stressed Aer profiles.

## E2: honest correctness and token size

For each `N` in 128, 512, 2048, and 8192, the simulation measures intended-recipient acceptance, wrong-recipient acceptance, checked-set size, undersized-check rejection, and verification error. It uses 4,000 trials except at `N=8192`, which uses 1,500. The model parameter `n_min` is instantiated as 33, 162, 707, and 2,951, respectively, using a prespecified maximum honest check-set shortfall probability of 0.001 at the policy's minimum detection count.

## E3: conflicting presentation

The simulation evaluates honest-copy, Breidbart, and random-evidence strategies at two complementary recipient endpoints. Both checks use one immutable Stage-I transcript and one common Stage-II routing instruction. The primary metric is joint acceptance. Wilson 95% intervals are reported, including an upper endpoint when zero events are observed; these finite attack-specific results do not instantiate the protocol-level unforgeability parameter.

## E4: noise, loss, and threshold sensitivity

The experiment reports honest error under the three Aer profiles, abort behavior as detection probability changes, and the robustness-security trade-off for error thresholds from 0 to 0.20.

## E5: local verification performance

Direct verification uses 1,000 repetitions per token size. Reported throughput is the inverse mean execution time for the local vectorized decision function and excludes communication, preparation, signing, persistence, and settlement.

## E6: controlled local-versus-online API comparison

FastAPI is exercised through an in-process ASGI transport. Stage-I preparation fixes the transcript and attack mode. The wallet-facing presentation operation selects recipient `b` and derives `c = b xor z`; the distinct QPS route operation receives only `(qid, c)`, stores no recipient or holder selection secret, and accepts one instruction. The timed local endpoint begins after that blind route has been fixed and has no injected remote delay. The comparator executes the same verification after a controlled 0, 10, 25, 50, or 100 ms round trip. This isolates the post-routing local-verification component; it does not measure routing fanout, process isolation, or the QT1 privacy parameter and is not a benchmark of a named production network.

## E7: reserve and double-redemption contract tests

Fourteen Hardhat tests cover reserve conservation, activation, replay, two competing recipient-signed certificates, detection/check/error thresholds, token-specific recipient eligibility, signature binding, cutoff release, insufficient reserve, and revocation-safe claiming. Revocation tests reject a notice shorter than the configured interval, confirm that a certificate presented during the valid notice interval remains settleable after the effective cutoff, reject a later presentation, and release reserve only after the submission window. Gas is recorded separately from monetary fees.

## E8: connected API-to-contract run

The end-to-end script fixes an immutable Stage-I transcript through FastAPI, creates one wallet-side recipient presentation, submits only the blind routing bit to the QPS route endpoint, records `rho = H(qid, c_prep, c)`, verifies the routed token under the preparation-bound policy, has the named recipient sign an EIP-712 certificate containing the presentation time, evidence hash, and measured counts, redeems it on Hardhat, and checks the final state and reserve invariant.

## E9: optional IBM hardware spot-check

Six circuits with 1,024 shots each compare deterministic matched-basis measurements and Breidbart distributions. The job is intentionally small to respect the Open-plan QPU allowance. Its purpose is limited hardware validation.

The completed job ran on `ibm_marrakesh`. The four matched-basis circuits
produced 4,080 correct outcomes in 4,096 shots (99.609%), and the two
Breidbart circuits produced 1,724 expected outcomes in 2,048 shots (84.180%).
The saved job metrics report four QPU charge seconds and completed status.
