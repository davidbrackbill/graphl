from world import *
p = json.load(open(f"{RUN}/state.json"))["progress"]
last = [p["attempts"][i] for i in p["now"].values()]
caught = {i for job in last for i in job.get("catches", [])}
print("needs you:", ", ".join(a["job"] + f" ended with {a['code']}" for a in last if a["state"] == "fail" and a["id"] not in caught))
