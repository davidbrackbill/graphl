# Stands in for: codex exec --output-schema review.json. Passes only what's approved and low risk
from world import *
if SCENARIO == "reviewer_crashes": sys.exit("codex: connection lost")
no = {"rejected_once": 1, "always_rejected": 99, "long_road": 2}.get(SCENARIO, 0)
verdict, risk = "reject" if TRY <= no else "approve", 7 if SCENARIO == "risky" else 2
done({"verdict": verdict, "risk": risk, "commit": answer("patch")["commit"], "comments": ["add a test for refunds"] if verdict == "reject" else []}, 0 if verdict == "approve" and risk < 4 else 1)
