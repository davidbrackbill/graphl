from world import *
if SCENARIO == "gh_down": sys.exit("could not reach GitHub")
done({"status": "fine"} if SCENARIO == "healthy" else {"status": "broken", "run": 4182, "failure": "test_totals: expected 24, got 19"})
