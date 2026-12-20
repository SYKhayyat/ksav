-- The Lua half of the TeX sandbox (#292).
--
-- `--safer` is not usable with luaotfload in TeX Live 2025: luaotfload refuses
-- to load under it. The document's own Lua is instead held to the job directory
-- and the font cache: it reads what TeX needs and cannot write elsewhere, start
-- a process, or open a socket (`--nosocket` is passed by the runner).
do
  local job = os.getenv("KSAV_TEX_JOB_DIR") or ""
  local var = os.getenv("TEXMFVAR") or ""
  local function normalize(p)
    if type(p) ~= "string" or p == "" then return nil end
    p = p:gsub(string.char(92), "/")
    if p:sub(1, 1) ~= "/" then
      if job == "" then return nil end
      p = job:gsub(string.char(92), "/") .. "/" .. p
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
