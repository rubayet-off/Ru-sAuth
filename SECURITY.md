# Security policy

## Reporting a vulnerability

Please do **not** open a public issue for security problems.

Use GitHub's private vulnerability reporting (the **Security** tab of this repository,
then **Report a vulnerability**). Include the affected version, steps to reproduce and the
impact you expect.

You will get an answer within 7 days. Once a fix is released, the report is credited
(unless you prefer otherwise).

## Supported versions

Only the latest minor release receives security fixes. Versions before 1.0 are
pre-releases and have not had an independent security review.

## Scope

In scope: anything in `packages/` that weakens authentication, session handling, code
verification, password storage, rate limiting or data isolation.

Out of scope: vulnerabilities in your own application code, your hosting, or third-party
email and database providers.
