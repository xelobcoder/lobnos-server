# Analyzer result transmission history

The analyzer result history is retained independently from the current result
entry mode. A later manual save annotates the matching transmission records with
the employee and time of the override; it does not replace the transmitted
value.

## API

`GET /api/v1/result/analyzer-transmissions?tenantId={tenantId}`

The endpoint requires an authenticated admin, manager, or scientist session
whose tenant matches `tenantId`. Results are paginated (`page`, default `1`;
`pageSize`, default `20`, maximum `100`) and can be filtered with:

- `device`: analyzer name (`MindRay`, `AgileS20`, or `BioeLab`)
- `ascensionid`, `testid`: ordered test or test identifiers
- `overridden`: `true` or `false`
- `from`, `to`: inclusive `YYYY-MM-DD` received-date range

Each row includes the mapped field and original transmitted value, analyzer,
ordered test, receiving employee and timestamp, and `was_manually_overridden`.
If manually overridden, `manual_override_by`, `manual_override_by_name`, and
`manual_override_at` identify the later save. The transmitted value is encrypted
at rest.

The laboratory UI is available under **Laboratory Operations → Records &
Auditing → Analyzer Transmissions**.
