"""Build a portable directory submission. Run from any working directory."""
from pathlib import Path
import json
from zipfile import ZipFile, ZIP_DEFLATED

here = Path(__file__).resolve().parent
icons = here.parents[1] / "web/public/icons"
plugin = json.loads((here / "plugin.json").read_text())
ext = plugin["extensions"]["com.openai"]
cases = ext["review"]["test_cases"]
assert len(cases["positive"]) == 5 and len(cases["negative"]) == 3
assert len(ext["interface"]["shortDescription"]) <= 30 and not ext.get("apps")
assert json.loads((here / "mcp.json").read_text())["mcpServers"]["drivein"]["type"] == "streamable-http"
with ZipFile("Check-in-0.2.0.zip", "w", ZIP_DEFLATED) as out:
    for file in ("plugin.json", "mcp.json"):
        out.write(here / file, file)
    out.write(icons / "icon-512.png", "assets/drivein.png")
    out.write(icons / "apple-touch-icon-180.png", "assets/compact.png")
