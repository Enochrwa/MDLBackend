# notices

In-app notices (Sprint 18, U4; ADR 0023). `NoticeSink.send` is called by the assessments, internships and
certificates services. It does nothing for inactive accounts or when "In the app" is off, and never throws.

`GET /notices`, `GET /notices/unread-count`, `POST /notices/read-all`, `POST /notices/:id/read`: signed-in only, and
always scoped to the caller. Rows expire after 90 days and are part of export and purge.
