import { Navigate, Route, Routes } from "react-router-dom";
import { Shell } from "./components/Shell";
import { useApp } from "./context/AppContext";
import { About } from "./pages/About";
import { CreateGame } from "./pages/CreateGame";
import { Home } from "./pages/Home";
import { JoinGame } from "./pages/JoinGame";
import { Leaderboard } from "./pages/Leaderboard";
import { LobbyPage } from "./pages/LobbyPage";
import { NotFound } from "./pages/NotFound";
import { Options } from "./pages/Options";
import { Play } from "./pages/Play";
import { Profile } from "./pages/Profile";
import { Rules } from "./pages/Rules";
import { TablePage } from "./pages/TablePage";
import { User } from "./pages/User";

export function App() {
  const { user } = useApp();

  return (
    <Shell>
      <Routes key={user?.id ?? "guest"}>
        <Route path="/" element={<Home />} />
        <Route path="/play" element={<Play />} />
        <Route path="/game/create" element={<CreateGame />} />
        <Route path="/game/join" element={<JoinGame />} />
        <Route path="/game/lobby/:code" element={<LobbyPage />} />
        <Route path="/table" element={<TablePage />} />
        <Route path="/room/:code" element={<TablePage />} />
        <Route path="/leaderboard" element={<Leaderboard />} />
        <Route path="/scores" element={<Navigate to="/leaderboard" replace />} />
        <Route path="/rules" element={<Rules />} />
        <Route path="/about" element={<About />} />
        <Route path="/user" element={<User />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/options" element={<Options />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Shell>
  );
}
