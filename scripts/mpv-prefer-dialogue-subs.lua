-- Prefer full English dialogue subs over "Signs / Songs" defaults.
mp.register_event("file-loaded", function()
  local tracks = mp.get_property_native("track-list") or {}
  local best_id = nil
  local best_score = -1

  for _, t in ipairs(tracks) do
    if t.type == "sub" then
      local lang = (t.lang or ""):lower()
      local title = (t.title or ""):lower()
      local eng = lang == "" or lang:match("^en") or lang == "eng"
      if eng then
        local score = 10
        if title:find("sign", 1, true) or title:find("song", 1, true) then
          score = 1
        elseif title:find("forced", 1, true) then
          score = 2
        elseif title:find("dialogue", 1, true) or title:find("full", 1, true) then
          score = 100
        else
          score = 50 -- unlabeled eng softsub — usually dialogue
        end
        if score > best_score then
          best_score = score
          best_id = t.id
        end
      end
    end
  end

  if best_id then
    mp.set_property("sid", tostring(best_id))
  end
  mp.set_property("sub-visibility", "yes")
end)
