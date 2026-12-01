-- Each saved window's size, position and state (D6, D-063), next to its tabs in session_tabs
-- (same window_ordinal). Bounds are the window's normal bounds in DIPs; 'maximized' and
-- 'fullscreen' windows are restored to those bounds and then maximized or made full screen.
-- Rewritten with session_tabs on every save; private windows are never saved (D-051).
CREATE TABLE session_windows (
  window_ordinal INTEGER PRIMARY KEY CHECK (window_ordinal >= 0),
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  state TEXT NOT NULL DEFAULT 'normal' CHECK (state IN ('normal', 'maximized', 'fullscreen'))
) STRICT;
