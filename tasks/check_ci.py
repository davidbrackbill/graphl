from world import *
if SCENARIO == "gh_down": sys.stderr.write("could not reach GitHub\n"); sys.exit(2)
if SCENARIO == "healthy": print("CI is fine"); sys.exit()
done({"run": 4182, "failure": "test_totals: expected 24, got 19"}, 1)
