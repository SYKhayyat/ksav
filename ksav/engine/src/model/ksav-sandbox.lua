-- The Lua half of the TeX sandbox (#292).
--
-- `--safer` is not usable with luaotfload in TeX Live 2025: luaotfload refuses
-- to load under it. The document's own Lua is instead held to the job directory
-- and the font cache: it reads what TeX needs and cannot write elsewhere, start
-- a process, or open a socket (`--nosocket` is passed by the runner).
do
  local job = os.getenv("KSAV_TEX_JOB_DIR") or ""
  local var = os.getenv("TEXMFVAR") or ""
  -- Captured before the document runs: relative paths are taken from wherever
  -- the process is now, so a `chdir` cannot move them out from under the check.
  local currentdir = lfs and lfs.currentdir
  local function normalize(p)
    if type(p) ~= "string" or p == "" then return nil end
    p = p:gsub(string.char(92), "/")
    if p:sub(1, 1) ~= "/" then
      local base = currentdir and currentdir() or job
      if not base or base == "" then return nil end
      p = base:gsub(string.char(92), "/") .. "/" .. p
    end
    local parts = {}
    for part in p:gmatch("[^/]+") do
      if part == ".." then table.remove(parts)
      elseif part ~= "." and part ~= "" then parts[#parts + 1] = part end
    end
    return "/" .. table.concat(parts, "/")
  end
  local roots = {}
  for _, root in ipairs({job, var}) do
    local n = root ~= "" and normalize(root) or nil
    if n then roots[#roots + 1] = n end
  end
  local function inside(p, root)
    return p == root or p:sub(1, #root + 1) == root .. "/"
  end
  local function allow_write(p)
    local n = normalize(p)
    if not n then return false end
    for _, root in ipairs(roots) do
      if inside(n, root) then return true end
    end
    return false
  end
  local open = io.open
  io.open = function(p, mode)
    mode = mode or "r"
    if mode:find("[wa%+]") and not allow_write(p) then
      error("ksav: writing files from Lua is disabled")
    end
    return open(p, mode)
  end
  local function deny(name)
    return function() error("ksav: " .. name .. " is disabled in a document") end
  end
  -- Refuse a call whose path arguments, at these positions, are not writable.
  local function guard(lib, name, ...)
    local real, at = lib and lib[name], {...}
    if not real then return end
    lib[name] = function(...)
      for _, i in ipairs(at) do
        if not allow_write((select(i, ...))) then
          error("ksav: " .. name .. " outside the job is disabled")
        end
      end
      return real(...)
    end
  end
  -- `io.output` given a name opens it for writing; given a handle, or nothing,
  -- it opens nothing.
  local output = io.output
  io.output = function(file)
    if type(file) == "string" and not allow_write(file) then
      error("ksav: writing files from Lua is disabled")
    end
    return output(file)
  end
  if gzip and gzip.open then
    local gzopen = gzip.open
    gzip.open = function(p, mode)
      if mode and mode:find("[wa%+]") and not allow_write(p) then
        error("ksav: writing files from Lua is disabled")
      end
      return gzopen(p, mode)
    end
  end
  guard(lfs, "mkdir", 1)
  guard(lfs, "rmdir", 1)
  guard(lfs, "touch", 1)
  guard(lfs, "lock_dir", 1)
  -- A link inside the job that points outside it would pass the check.
  if lfs then lfs.link = deny("lfs.link") end
  -- A C library is any code at all, and `debug` can read the real `io.open`
  -- back out of the wrapper above.
  if package then package.loadlib = deny("package.loadlib") end
  if debug then
    for _, name in ipairs({"getupvalue", "setupvalue", "upvalueid", "upvaluejoin",
                           "getlocal", "setlocal", "getregistry", "sethook"}) do
      if debug[name] then debug[name] = deny("debug." .. name) end
    end
  end
  io.popen = deny("io.popen")
  io.tmpfile = deny("io.tmpfile")
  os.execute = deny("os.execute")
  local remove_ = os.remove
  os.remove = function(p)
    if not allow_write(p) then error("ksav: os.remove outside the job is disabled") end
    return remove_(p)
  end
  local rename_ = os.rename
  os.rename = function(a, b)
    if not allow_write(a) or not allow_write(b) then
      error("ksav: os.rename outside the job is disabled")
    end
    return rename_(a, b)
  end
  os.tmpname = deny("os.tmpname")
  if os.spawn then os.spawn = deny("os.spawn") end
  if os.exec then os.exec = deny("os.exec") end
  local loadfile_ = loadfile
  loadfile = function(path, ...)
    if path and not allow_write(path) then
      error("ksav: loadfile outside the job is disabled")
    end
    return loadfile_(path, ...)
  end
  local dofile_ = dofile
  dofile = function(path, ...)
    if path and not allow_write(path) then
      error("ksav: dofile outside the job is disabled")
    end
    return dofile_(path, ...)
  end
end
