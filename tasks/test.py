from world import *
bad = {"tests_fail_once": 1, "tests_never_pass": 99, "long_road": 1}.get(SCENARIO, 0)
if ROUND <= bad: print("FAILED test_totals: expected 24, got 23"); sys.exit(1)
print("12 passed")
