"""Regenerate the searchable projection after updating shared/bmw."""
from pathlib import Path
import json

root = Path(__file__).resolve().parents[2]
catalog = root / "shared/bmw"
rows = []
for name in ("classic", "modern", "supplement", "long-wheelbase"):
    for item in json.loads((catalog / (name + ".json")).read_text()):
        cells = [item[key] for key in ("chassis", "model", "engine", "drive", "market", "gearbox")]
        assert all(not set(cell).intersection("\t\n\r") for cell in cells)
        rows.append("\t".join(cells))
(root / "server/internal/garagemcp/bmw.tsv").write_text("\n".join(sorted(set(rows))) + "\n")
