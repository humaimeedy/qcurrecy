from __future__ import annotations

from pathlib import Path

from .aer_calibration import load_profiles
from .api import create_app


ROOT = Path(__file__).resolve().parents[2]
PROFILES = load_profiles(ROOT / "outputs" / "raw" / "aer_calibration.json")
app = create_app(PROFILES)
