# local/ — your private overlay

Tracked here: `README.md`, `patterns.example.json`, `registry.example.json`.
Git-ignored (yours, never committed): `patterns.json`, `registry.json` (and anything else you add,
such as `local/patches/`).

Copy an example to its real name and edit:

```bash
cp local/patterns.example.json local/patterns.json
cp local/registry.example.json local/registry.json
```

What happens when they exist:

- `node src/run_audit.ts ...` loads `rules/known_patterns.json`, then merges `local/patterns.json`:
  `log_spam` and `profiler.suspects` entries replace a base entry with the same `id` or are added
  (sorted by id); `jvm.required_pairs` are appended (unique, sorted). The base file is never modified.
  Pass `--local <dir>` to use another directory.
- `node fixes-and-resolutions/apply_resolutions.ts ...` loads `fixes-and-resolutions/registry.json`,
  then merges `local/registry.json`: a local `id` overrides the base entry; new ids are appended in
  sorted order. New entries can use the built-in generic planners:
  - `kind: "jar-install"` — `jar_source` (absolute, or relative to the repo root / `fixes-and-resolutions/`),
    `jar_target_name`, `jar_sha256`, optional `requires_mods` (jar-name prefixes that must be enabled).
  - `kind: "config-tuning"` — `config_edit: { file, key, from, to }` for one numeric JSON key
    (the simulated edit must parse and change only that key).
  Local fixes go through the same gates as the built-ins: preconditions, dry-run, `.bak.<UTC>`,
  SHA-256 in `state.json`, `--revert`. Pass `--local-dir <dir>` to use another overlay directory.

See `LOCAL-CUSTOMIZATION.md` in the repo root for the veteran guide (Mixin hygiene, measurement
discipline, where to push further).
