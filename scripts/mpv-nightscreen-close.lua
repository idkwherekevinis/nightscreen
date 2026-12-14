-- Closing the player yourself (q, Q, the window's close button or a media
-- Stop/Power key) means "stop", not "this episode is over". mpv exits with
-- code 0 in both cases, so these keys quit with code 7 instead, and
-- scripts/mpv-play.sh tells Nightscreen to stop TV mode rather than start the
-- next episode. Where you were is written to $NIGHTSCREEN_CLOSE_FILE so Start
-- can pick up from there.
local CLOSED_BY_USER = 7

local function close()
  local path = os.getenv("NIGHTSCREEN_CLOSE_FILE")
  if path and path ~= "" then
    local pos = mp.get_property_number("time-pos")
    local dur = mp.get_property_number("duration")
    local f = io.open(path, "w")
    if f then
      f:write(string.format("%d %d\n", math.floor(pos or -1), math.floor(dur or -1)))
      f:close()
    end
  end
  mp.commandv("quit", tostring(CLOSED_BY_USER))
end

-- STOP and POWER are remote and media keys; mpv binds them to a plain quit
-- (code 0), which would read as the end of the episode and start the next one.
for _, key in ipairs({ "q", "Q", "CLOSE_WIN", "STOP", "POWER" }) do
  mp.add_forced_key_binding(key, "nightscreen-close-" .. key, close)
end
