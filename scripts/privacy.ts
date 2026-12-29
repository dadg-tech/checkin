// Run from the repository root with Node 24. Gitleaks separately checks credentials.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

// SHA-256 of lowercase operator handles, domain suffixes and deployment IDs.
// Use only for identifiers, never passwords or other low-entropy secrets.
const blocked = new Set([
  "5a80aa431d1805ee062a60b295b084ff17a5fb4dbb390077d67ae5513e5acd8c",
  "a905d5f6c8c21058e2d9c8e6bcab59d35ba624e99221d91ce9674c35a6c26e83",
  "0461129db8ba4cca38bbd5e913846dcde2c94d99fe2a70fa9e15315c447b1af6",
  "78a055caca63f7d0e4e0d1b9795953e2c2acfe01aef16abac307905482749607",
  "fbdcf4aabb6f9924556cec1cba761795e4fb8a6780978c78f5be7a88a592144f",
  "b1692ed8631a949b5f1cc6ef1b3de74f0ad212b53957b8143e0d40cb1f00b8c3",
  "51f53a07fe7035dd97219583cd0e344bcb3db4089e5bb92bc3cc7f1f6024ebd3",
  "741ccbbbb854c539b06926828bb365dce4cca707c13e36e7ee9e7bfec9b2f1d5",
  "17035c6c7575e4ea956b8b0a22f9b6acbad78200d811f03f5eeebe05f551a243",
  "95e73bca05cf7e60f63b0a286d6b4a90810a20072989bfaf98b2e60d06d40555",
  "e20ab381ab4c9b6808faeb605785ed22a396f2bcbe2b91d19362cfa1fb0df60c",
  "9cc995835d97bdd18b5b9c176c34535741549a7ba749a57bf24e9a7db7f2debf",
  "ec13641c94e96e50b428feb86dc813c43a28dcd3cc93cbd18bd11bcb8f4421a4",
  "4c12dbaaa6401893f9c7765c54db720fd0a5e47ab5325871b98daa9dea079b53",
]);

// Compressed content cannot be checked as plain text. Review unpacked members
// before updating pins, even for formats with a different extension such as XLSX.
const archives = new Map([
  ["web/e2e/fixtures/bank-alfa.xlsx", "2093087b6a6fa5d90b02af7c6180f6783d5cd17a6e6834a3b571834bc25de609"],
  ["web/public/assets/sts-ocr-8741641/eng.traineddata.gz", "f1c22599ed6fd3eb821d87fdb43e09f98b61179a4abe38c43cfca2cdcb9f5ec2"],
  ["web/public/assets/sts-ocr-8741641/rus.traineddata.gz", "5693b2a0efe21b66d3d8e74c53fcfb1f836e0a0169373633facc617479164df5"],
  ["web/public/checkin-grok-bot.zip", "1532e8f98a2528e8d2e5aff851cc39fd3b6e2aa4a40bd2b6f2841fe1836d1a31"],
]);

function isArchive(path: string, data: Buffer): boolean {
  return /\.(zip|jar|war|whl|apk|tar|tgz|gz|bz2|xz|7z|rar|zst|lz4|br|deb|rpm|xlsx)$/i.test(path)
    || /^(504b0304|504b0506|504b0708|1f8b|425a68|fd377a585a00|377abcaf271c|52617221|28b52ffd|04224d18)/.test(data.subarray(0, 8).toString("hex"))
    || data.toString("ascii", 257, 262) === "ustar";
}

export function privateText(text: string, fingerprints: ReadonlySet<string> = blocked): string | undefined {
  if (/(?:^|[\s"'=])(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])[\w.-]+[\\/]/m.test(text)) return "local home directory";
  if (/[\w-]+\.(?:chatgpt\.site|ts\.net|internal|lan)\b/i.test(text)) return "private host";
  if (/@(?:gmail\.com|icloud\.com|mail\.ru|yandex\.ru)\b/i.test(text)) return "personal email";
  if (/(?:integrations[\\/][\w-]+-site|ops[\\/](?:vps|home-ci)|\.openai[\\/]hosting\.json)\b/i.test(text)) return "private integration or deployment path";
  for (const word of new Set(text.toLowerCase().match(/[\p{L}\d_]+(?:[.-][\p{L}\d_]+)*/gu) ?? [])) {
    if (word.length < 4) continue;
    const parts = word.split(".");
    const candidates = new Set([word, ...word.split(/[._-]/)]);
    for (let i = 1; i < parts.length; i++) candidates.add(parts[i - 1] + "." + parts[i]);
    for (const value of candidates) {
      if (value.length >= 4 && fingerprints.has(digest(value))) return "private identifier";
    }
  }
}

export function privateFile(path: string, data: Buffer): string | undefined {
  if (/(^|\/)(?:\.(?:t3|codex|cursor|agents|audit|ssh|openai)|backups|server\/data)(\/|$)/i.test(path)) return "local directory";
  if (/(^|\/)(?:\.env(?!\.example$)(?:\..*)?|id_rsa|[^/]*_ed25519|[^/]*\.env|\.npmrc|\.netrc)$|\.(?:pem|key|p12|pfx|db|sqlite3?|log)(?:-wal|-shm)?$/i.test(path)) return "local configuration or data";
  const reason = privateText(path);
  if (reason) return reason;
  if (archives.has(path) || isArchive(path, data)) {
    return archives.get(path) === digest(data) ? undefined : "unreviewed archive";
  }
  let text = data.toString("utf8");
  if (["README.md", "README.en.md", "CHANGELOG.md"].includes(path)) {
    // Only the two public Markdown destinations are approved for publication.
    text = text.replace(/\]\(https:\/\/drivein\.dadg\.ru\/(?:demo)?\)/g, "]()");
  }
  return privateText(text);
}

const meta = import.meta as ImportMeta & { readonly main?: boolean };
if (meta.main) {
  const paths = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  for (const [i, path] of paths.entries()) {
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(path);
    } catch (err) {
      // Only an unstaged deletion in the working tree is absent. A tracked
      // dangling symlink still yields stats from lstatSync and is rejected below.
      if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") continue;
      throw err;
    }
    const reason = stat.isFile() ? privateFile(path, readFileSync(path)) : "non-regular file";
    if (reason) {
      console.error(`Privacy check failed: ${reason} in tracked file #${i + 1} (git ls-files order)`);
      process.exitCode = 1;
    }
  }
}
