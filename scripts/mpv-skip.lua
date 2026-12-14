-- Skip openings, endings and recaps. Nightscreen passes the ranges (from
-- AniSkip) with --script-opts-append:
--   nightscreen-skip-times=op:85.2-175.1+ed:1290-1380   (kinds: op, ed, recap)
--   nightscreen-skip-auto=yes|no
-- auto=yes: jump past a range when playback enters it (once per range, and
--   only at its start, so seeking back into it plays it). An ending is only
--   skipped when it finishes at least 5 s before the end of the file.
-- auto=no: while inside a range, show "Press S to skip ..." and bind s.
-- "script-message nightscreen-skip" (the phone remote, over IPC) skips the
-- range playback is in, in either mode.
local AUTO_WINDOW = 2   -- seconds after a range starts in which auto-skip acts
local END_MARGIN = 5    -- an ending this close to the end of file is not auto-skipped
local NAMES = { op = "intro", ed = "outro", recap = "recap" }
local CHAPTER_TITLES = { op = "Opening", ed = "Ending", recap = "Recap" }

local function script_opt(key)
  local opts = mp.get_property_native("options/script-opts") or {}
  return opts[key]
end

local ranges = {}
for kind, s, e in string.gmatch(script_opt("nightscreen-skip-times") or "", "(%a+):([%d%.]+)%-([%d%.]+)") do
  local start, stop = tonumber(s), tonumber(e)
  if NAMES[kind] and start and stop and stop > start and #ranges < 6 then
    ranges[#ranges + 1] = { kind = kind, start = start, stop = stop, done = false }
  end
end
if #ranges == 0 then return end
table.sort(ranges, function(a, b) return a.start < b.start end)
local auto = script_opt("nightscreen-skip-auto") == "yes"

local current = nil -- the range playback is in, if any
local bound = false

local function skip(range, how)
  if not range then return end
  range.done = true
  mp.commandv("seek", tostring(range.stop), "absolute+exact")
  mp.osd_message((how or "Skipped ") .. NAMES[range.kind], 2)
end

local function skip_current()
  skip(current)
end

local function set_binding(on)
  if on and not bound then
    mp.add_forced_key_binding("s", "nightscreen-skip", skip_current)
  elseif not on and bound then
    mp.remove_key_binding("nightscreen-skip")
  end
  bound = on
end

local function may_auto_skip(range, pos)
  if not auto or range.done or pos - range.start > AUTO_WINDOW then return false end
  if range.kind ~= "ed" then return true end
  local duration = mp.get_property_number("duration")
  return duration ~= nil and range.stop < duration - END_MARGIN
end

mp.observe_property("time-pos", "number", function(_, pos)
  if not pos then return end
  local inside = nil
  for _, r in ipairs(ranges) do
    if pos >= r.start and pos < r.stop - 0.5 then inside = r break end
  end
  if inside ~= current then
    current = inside
    set_binding(current ~= nil)
    if current and may_auto_skip(current, pos) then
      skip(current)
    elseif current then
      local left = math.max(1, math.min(5, current.stop - pos))
      mp.osd_message("Press S to skip " .. NAMES[current.kind], left)
    end
  end
end)

-- Mark the ranges as chapters, unless the file has chapters of its own.
mp.register_event("file-loaded", function()
  local existing = mp.get_property_native("chapter-list") or {}
  if #existing > 0 then return end
  local list, at = {}, 0
  for _, r in ipairs(ranges) do
    if r.start > at + 1 then list[#list + 1] = { title = "Episode", time = at } end
    list[#list + 1] = { title = CHAPTER_TITLES[r.kind], time = r.start }
    at = r.stop
  end
  list[#list + 1] = { title = "Episode", time = at }
  mp.set_property_native("chapter-list", list)
end)

mp.register_script_message("nightscreen-skip", skip_current)
