The document preview stays off until `productie` runs a converter. Steps are
in docs/deployment.md, "Service: `converter`". In order: create the GitHub
environment `converter` with the secret `ZAD_API_KEY`. Define the `converter`
component with `zadctl component add`, attached to no deployment and without
`publish-on-web`, and pin its limits with `zadctl component update`. Add its
basic-auth credentials and `health-check` probe. Run
the `converter` workflow on `beta`, which attaches and rolls it out. Release,
then `zadctl env add -c backend --deployment productie` the converter's URL
and credentials.
