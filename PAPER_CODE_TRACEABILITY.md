# Paper-to-code traceability

| C7 claim or artifact | Reproducible source |
|---|---|
| BB84 and Breidbart circuit calibration | `src/qcurrency_experiments/aer_calibration.py`; `outputs/raw/aer_calibration.json` |
| Honest, random, and Breidbart presentations; immutable Stage-I transcript; blind one-time Stage-II route; preparation/routing/evidence domain separation | `src/qcurrency_experiments/qt1.py`; `tests/test_qt1.py` |
| Model parameter `n_min` and honest-shortfall derivation | `src/qcurrency_experiments/qt1.py`; `configs/experiment.yaml` |
| Token-size and conflicting-presentation table | `src/qcurrency_experiments/simulation.py`; `outputs/processed/size_attack_sweep.csv` |
| Noise and loss results | `outputs/processed/noise_loss_sweep.csv` |
| Threshold trade-off | `outputs/processed/threshold_tradeoff.csv` |
| Wilson confidence intervals | `src/qcurrency_experiments/statistics.py` |
| Direct throughput | `src/qcurrency_experiments/benchmark.py`; `outputs/processed/direct_throughput.csv` |
| Controlled API latency | `src/qcurrency_experiments/api.py`; `outputs/processed/api_latency.csv` |
| Policy-bound local verification; wallet/QPS logical view separation; QPS input restricted to `(qid, c)`; token-specific recipients; one-time routing; privacy-leak, endpoint, regeneration, and tamper rejection | `src/qcurrency_experiments/api.py`; `tests/test_api.py` |
| Reserve invariant, recipient-signed certificate, presentation/submission cutoffs, minimum revocation notice, and canonical redemption | `hardhat/contracts/QCurrencySettlement.sol` |
| Replay, competing-certificate, model-threshold, recipient-binding, future-effective revocation, and notice-interval tests | `hardhat/test/QCurrencySettlement.ts` |
| Gas counts | `hardhat/scripts/benchmark.ts`; `outputs/processed/hardhat_benchmark.json` |
| Connected FastAPI-to-Hardhat run | `hardhat/scripts/e2e-api.ts`; `outputs/processed/e2e_api_hardhat.json` |
| Protocol and performance figures | `src/qcurrency_experiments/plots.py`; `outputs/figures` |
| IBM rehearsal and completed hardware spot-check | `src/qcurrency_experiments/ibm_rehearsal.py`; `src/qcurrency_experiments/ibm_hardware.py`; `outputs/processed/ibm_hardware.json` |
