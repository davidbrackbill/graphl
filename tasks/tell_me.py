from world import *
p = json.load(open(f"{RUN}/state.json"))["progress"]
last = [p["attempts"][i] for i in p["last"].values()]
print("needs you:", ", ".join(a["job"] + (" ran out of tries" if a.get("spent") else " failed") for a in last if a["state"] == "fail"))
