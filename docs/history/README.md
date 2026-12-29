# Commit ID history

The GitHub repository (`beamaia/ekara-workbench`) uses SHA-256 object IDs. Ekara's first 100 commits were made in a SHA-1 repository and were converted with `git fast-export | git fast-import`. Contents, authors, dates and messages are unchanged; only the commit IDs differ.

Reports, ledgers and follow-up notes written before the conversion cite the old SHA-1 IDs, such as "fixed in 6a29939". To find the commit on GitHub, look up the old ID in `sha1-to-sha256.tsv`. It has columns `sha1`, `sha256` and `subject`, and a prefix match on the first column is enough.
