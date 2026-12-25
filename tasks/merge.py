from world import *
if answer("review")["commit"] != answer("patch")["commit"]: sys.exit("that isn't the commit that was reviewed")
if SCENARIO == "merge_conflict": sys.exit("merge conflict")
done({"merged": answer("patch")["commit"]})
