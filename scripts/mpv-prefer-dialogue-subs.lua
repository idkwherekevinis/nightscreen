-- Prefer full dialogue subs over "Signs / Songs" tracks in the chosen language.
-- Nightscreen passes its settings with --script-opts:
--   nightscreen-subs=yes|no        show subtitles at all
--   nightscreen-slang=eng+en+...   subtitle languages, most preferred first
local options = require("mp.options")
local opts = { subs = "yes", slang = "eng+en+enm+enUS+en-US+english" }
options.read_options(opts, "nightscreen")

local langs = {}
for code in string.gmatch(opts.slang, "[^+]+") do
  langs[#langs + 1] = code:lower()
end

-- Lower is better; nil means the track's language isn't wanted.
local function lang_rank(lang)
  lang = (lang or ""):lower()
  if lang == "" then return #langs end -- unlabeled tracks are usually the main language
  for i, code in ipairs(langs) do
    if lang == code or lang:sub(1, #code + 1) == code .. "-" then return i - 1 end
  end
  return nil
end

mp.register_event("file-loaded", function()
  if opts.subs ~= "yes" then
    mp.set_property("sub-visibility", "no")
    return
  end

  local tracks = mp.get_property_native("track-list") or {}
  local best_id, best_score = nil, -math.huge

  for _, t in ipairs(tracks) do
    if t.type == "sub" then
      local rank = lang_rank(t.lang)
      if rank then
        local title = (t.title or ""):lower()
        local score
        if title:find("sign", 1, true) or title:find("song", 1, true) then
          score = 1
        elseif title:find("forced", 1, true) then
          score = 2
        elseif title:find("dialogue", 1, true) or title:find("full", 1, true) then
          score = 100
        else
          score = 50 -- unlabeled softsub, usually dialogue
        end
        score = score - rank * 5
        if score > best_score then
          best_score, best_id = score, t.id
        end
      end
    end
  end

  if best_id then
    mp.set_property("sid", tostring(best_id))
  end
  mp.set_property("sub-visibility", "yes")
end)
