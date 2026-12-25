# Independent practice before Classroom

Only the independent practice feed uses this snapshot. The existing classroom course sync
requires an approved pairing and cannot supply a never-paired room. No course assignment,
review, Progress Log, attempt, deadline, receipt or grade is created by refresh.

- Deploy after the existing unpaired practice view and migration 056, on PostgreSQL 16.
  Back up both view definitions and verify the mapping, Handout and practice rosters first.
  Check that the practice schema and trigger are absent. Install install.sql once.
- The installed mapping activation reader supplies the verified ERP course and shard cards.
  The service runs that reader under its existing service account. Only never-paired rooms
  with no review history are eligible. The core source is unchanged. Reject missing, duplicate
  or stale input. Paired rooms still use their original feed.
- Only active registration with unique approved Google identity can receive a practice ref.
  Reuse a known learning ref, else create one per class and ERP contact. A new review for
  the matching approved course continues this ref without changing approval or existing reviews.
  Access stops on a new mapping, review, loss of identity, end of membership or stale snapshot.
  Paired membership checks then apply. The course catalog and ERP registrations are checked
  every 30 minutes. A failed refresh does not clear the saved roster. It expires after 75 minutes.
- Run node --test select.test.mjs and psql -v ON_ERROR_STOP=1 -f integration.sql in an
  isolated empty disposable database only. Test the real reader with refresh.py preview,
  compare the class and member counts and review differences before enabling the timer.
  Monitor systemd status and aggregate counts. Keep credentials and identities out of logs.
- To revert, stop only this timer, wait for an in-flight writer, restore the two saved views
  in a transaction with the removal of continue_unpaired_practice_ref on mapping.student_mapping_review.
  Keep private refs, reviews and all drafts. Never delete or regenerate the identity history.
