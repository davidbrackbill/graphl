from world import *
p = json.load(open(f"{RUN}/state.json"))["progress"]
last = [p["attempts"][i] for i in p["now"].values()]
print("needs you:", ", ".join(a["job"] + f" ended with {a['code']}" for a in last if a["state"] == "fail"))
