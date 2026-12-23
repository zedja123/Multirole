# Builds libocgcore.so from MASQPro's ocgcore folder, with the same flags as its tests/domain/build_core.py.
LUA := ocgcore/lua/src
LUA_SKIP := lbitlib lcorolib ldblib linit loadlib loslib ltests lua luac lutf8lib onelua
LUA_SRC := $(filter-out $(LUA_SKIP:%=$(LUA)/%.c),$(wildcard $(LUA)/*.c))
CORE_SRC := $(wildcard ocgcore/*.cpp ocgcore/RNG/*.cpp)
OBJ := $(LUA_SRC:%.c=obj/%.o) $(CORE_SRC:%.cpp=obj/%.o)

libocgcore.so: $(OBJ)
	g++ -shared -o $@ $^ -static-libgcc -static-libstdc++ -Wl,--no-undefined

obj/%.o: %.c
	@mkdir -p $(@D)
	g++ -x c++ -O2 -fPIC -I $(LUA) -include ocgcore/lua/luaconf-customize.h -c $< -o $@

obj/%.o: %.cpp
	@mkdir -p $(@D)
	g++ -std=c++17 -O2 -fPIC -fno-rtti -DOCGCORE_EXPORT_FUNCTIONS -fvisibility=hidden -I $(LUA) -c $< -o $@
