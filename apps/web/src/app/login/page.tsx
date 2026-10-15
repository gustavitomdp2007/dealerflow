import { LoginForm } from './LoginForm';

export default function LoginPage() {
  return (
    <main>
      <h1>Entrar al panel</h1>
      <p className="lead">Acceso para el equipo de la concesionaria.</p>
      <LoginForm />
    </main>
  );
}