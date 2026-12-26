"""Write frontend/v2/evidence.json: every figure the web page shows.

Run:  python -m pipelines.build_site_data

The page reads its numbers from this file and this file is built from
outputs/v2/, so a figure on the page cannot drift from the saved results.
"""
from __future__ import annotations

import pandas as pd

from deliveriq import config
from deliveriq.data.cleaning import load_clean
from pipelines.common import save_json

OUT = config.OUT_DIR
CITY = {"AGR": "Agra", "ALH": "Prayagraj", "AURG": "Aurangabad", "BANG": "Bengaluru", "BHP": "Bhopal",
        "CHEN": "Chennai", "COIMB": "Coimbatore", "DEH": "Dehradun", "GOA": "Goa", "HYD": "Hyderabad",
        "INDO": "Indore", "JAP": "Jaipur", "KNP": "Kanpur", "KOC": "Kochi", "KOL": "Kolkata",
        "LUDH": "Ludhiana", "MUM": "Mumbai", "MYS": "Mysuru", "PUNE": "Pune", "RANCHI": "Ranchi",
        "SUR": "Surat", "VAD": "Vadodara"}


def main():
    clean, _ = load_clean()
    ok = clean[clean["restaurant_coords_missing"] == 0]
    spots = ok.groupby(["city_code", "restaurant_id"])[["restaurant_lat", "restaurant_lon"]].first()
    cities = [{"code": c, "name": CITY[c], "restaurants": g.round(6).to_numpy().tolist()}
              for c, g in spots.groupby(level=0)]
    offsets = sorted((ok["delivery_lat"] - ok["restaurant_lat"]).round(3).unique().tolist())

    http = pd.read_csv(OUT / "phase5/fast_path_http.csv")
    parity = pd.read_csv(OUT / "phase5/fast_path_parity.csv", index_col=0)["value"]
    segments = pd.read_csv(OUT / "phase2/interval_coverage_by_segment.csv")
    seg = segments.query("segment == 'traffic'")
    fest = segments.query("segment == 'festival' and value == 'Yes'").iloc[0]
    models = pd.read_csv(OUT / "phase2/final_model_comparison.csv")
    paper = pd.read_csv(OUT / "phase6/paper_benchmark.csv")
    paper = paper[paper["protocol"].str.startswith(("published", "paper-style"))]
    ages = clean[clean["rider_age"].between(20, 39)].groupby("rider_age")["time_taken_min"].mean()

    save_json({
        "cities": cities,
        "training_offsets_deg": offsets,
        "speed": http.round(1).to_dict("records"),
        "parity": {k: float(v) for k, v in parity.items()},
        "coverage": seg[["value", "n", "split_cov_pct", "cqr_cov_pct", "split_width", "cqr_width"]]
        .round(1).to_dict("records"),
        "festival": {"n": int(fest["n"]), "cqr_cov_pct": round(float(fest["cqr_cov_pct"]), 1),
                     "split_cov_pct": round(float(fest["split_cov_pct"]), 1)},
        "models": models[["Model", "MAE", "R2", "within_5min_pct"]].round(3).to_dict("records"),
        "paper": paper[["protocol", "Model", "rows", "MSE", "R2"]].round(3).to_dict("records"),
        "age_steps": [[int(a), round(float(v), 2)] for a, v in ages.items()],
    }, config.ROOT / "frontend" / "v2" / "evidence.json")
    print("wrote frontend/v2/evidence.json:", len(cities), "cities,", len(spots), "restaurants")


if __name__ == "__main__":
    main()
