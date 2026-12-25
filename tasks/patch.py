# Stands in for: claude -p "fix this" --output-format json
from world import *
if SCENARIO == "patch_hangs": time.sleep(60)
time.sleep(float(os.environ.get("SLOW", 0.1)))
say("fixing:", answer("check_ci")["failure"])
if "FAILED" in log("test"): say("last time the tests said:", log("test").strip().splitlines()[-1])
if answer("review"): say("last time the reviewer said:", answer("review")["comments"])
done({"commit": f"c0de{TRY}", "lines": 40 * TRY})
