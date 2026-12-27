# Speaking 67 evidence recovery from 11 December 2026

These files are byte-for-byte copies used to reproduce the original evidence selection
investigation. They are archived under docs and carry no build or deployment changes.

- lab contains the local synthetic probe, its saved modules and ES module configuration.
  Run node lab/evidence-probe.mjs from this directory to exercise the injected fake
  transport. The probe does not contact an external provider.
- multi-exercise/provider-matrix.mjs is the historical fixture for the independent
  analyser. Its import assumes the original backend layout. Validation of the archived
  copy uses node --check. Running it with a configured provider can make real requests.
