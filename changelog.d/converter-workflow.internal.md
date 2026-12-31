The document converter has its own workflow: every change to
`containers/converter/` builds the image, runs a contract test against its
hardening flags and gates on trivy. A push to `beta` also publishes it, and a
manual run deploys it to production, apart from Waggle's own releases.
