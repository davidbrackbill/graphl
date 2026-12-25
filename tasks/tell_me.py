from world import *
state = json.load(open(f"{RUN}/state.json"))
print("needs you:", ", ".join(f"{n} {s}" for n, s in state["state"].items() if s in ("fail", "blocked")) or f"review said {answer('review').get('verdict')}, risk {answer('review').get('risk')}")
