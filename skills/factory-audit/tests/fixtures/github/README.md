# GitHub fixtures

Written by hand from the response shapes of the GitHub REST API (repository, branch, rules for a
branch, branch protection, workflow runs). Every name is invented. Each file maps a "gh api" path
to one response: "http" is the HTTP status, "body" the JSON body, "raw" a body that is not JSON,
and "error" a spawn error code. The key "*" answers every path; only gh-missing uses it. A path that a fixture does not list
fails the test, so a fixture lists each expected 404 itself. remote.test.mjs turns an entry
into the text that "gh api --include" prints.
