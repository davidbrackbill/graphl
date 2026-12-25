"""The pretend world. SCENARIO picks what goes wrong, so every path in the graph can be tried."""
import json, os, sys, time
SCENARIO, ROUND, RUN = os.environ.get("SCENARIO", "fixed"), int(os.environ["ROUND"]), os.environ["RUN_DIR"]
def answer(name):
    try: return json.load(open(f"{RUN}/{name}.json"))
    except OSError: return None
def log(name):
    try: return open(f"{RUN}/{name}.log").read()
    except OSError: return ""
def say(*a): print(*a, file=sys.stderr)
def done(v): print(json.dumps(v)); sys.exit(0)
