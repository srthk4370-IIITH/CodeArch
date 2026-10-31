from .util import helper
_cache = {}
class Engine:
    def run(self):
        return helper(1) + self.step()
    def step(self):
        _cache['k'] = 1
        return 0
