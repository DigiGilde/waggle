The trivy filesystem scan downloads its vulnerability database in a retried
step of its own, so a failed download no longer fails the scan as a finding.
