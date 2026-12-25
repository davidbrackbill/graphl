"""The pretend world. SCENARIO picks what goes wrong, so every path in the graph can be tried."""
import json, os, sys, time
SCENARIO, TRY, RUN = os.environ.get("SCENARIO", "fixed"), int(os.environ["CHAIN_TRY"]), os.environ["RUN_DIR"]
def log(name):
    try: return open(f"{RUN}/{name}.log").read()
    except OSError: return ""
def answer(name):
    """The JSON a job printed last."""
    try: return json.loads(log(name).strip().splitlines()[-1])
    except (IndexError, ValueError): return None
def say(*a): print(*a, file=sys.stderr)
def done(v, code=0): print(json.dumps(v)); sys.exit(code)
