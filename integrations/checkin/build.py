"""Build reproducible client bundles from an explicit list of public files."""

from pathlib import Path
from zipfile import ZipFile, ZipInfo

root = Path(__file__).resolve().parent
public = root.parents[1] / "web/public"


def pack(filename, files):
    with ZipFile(public / filename, "w") as bundle:
        for name, source in files.items():
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            bundle.writestr(entry, source.read_bytes())


pack("checkin-grok-bot.zip", {
    ".cursor-plugin/plugin.json": root / "grok-bot/.cursor-plugin/plugin.json",
    "mcp.json": root / "grok-bot/mcp.json",
    "skills/checkin/SKILL.md": root / "SKILL.md",
    "assets/checkin.svg": root / "grok-bot/assets/checkin.svg",
})
