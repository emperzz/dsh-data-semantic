## 1. SQLite domain service

- [x] 1.1 Test and implement atomic source configuration, recursive discovery and source-bound database selection in `semantic-core`.
- [x] 1.2 Test and implement metadata, bounded SQL results and read-only enforcement using the SQLite subprocess.

## 2. DSH and workbench

- [x] 2.1 Register authenticated DSH fetch and read-only session tools using the shared service. Build the SQLite subprocess with the host plugin.
- [x] 2.2 Add the source form, database selection, schema viewer and SQL results to the full-page workbench using stable DSH controls and theme tokens.

## 3. Verification and documentation

- [x] 3.1 Verify the locked DSH with a clean home, synthetic SQLite databases, and a local session tool read. Document startup and use in README.
- [x] 3.2 Run strict OpenSpec validation, type checking, build, unit and browser regression, and the external BIRD smoke check. Record results.
