# Stands in for: codex exec --output-schema review.json
from world import *
if SCENARIO == "reviewer_crashes": sys.exit("codex: connection lost")
no = {"rejected_once": 1, "always_rejected": 99, "long_road": 1}.get(SCENARIO, 0)
verdict = "reject" if ROUND <= no else "approve"
done({"verdict": verdict, "risk": 7 if SCENARIO == "risky" else 2, "commit": answer("patch")["commit"], "comments": ["add a test for refunds"] if verdict == "reject" else []})
