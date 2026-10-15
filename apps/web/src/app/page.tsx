export default function HomePage() {
  return (
    <main>
      <h1>DealerFlow</h1>
      <p className="lead">Plataforma para concesionarias de autos.</p>

      <div className="card">
        <h2 style={{ fontSize: '1rem', margin: '0 0 0.5rem' }}>Estado de la plataforma</h2>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem', margin: 0 }}>
          Este es el home de la plataforma (no el de un tenant). La web publica de cada
          concesionaria se sirve en <code>http://{`{slug}`}.localhost:3000</code>.
        </p>
      </div>

      <div className="card">
        <h2 style={{ fontSize: '1rem', margin: '0 0 0.5rem' }}>Tenants de prueba</h2>
        <p style={{ color: 'var(--color-muted)', fontSize: '0.875rem', margin: 0 }}>
          <code>http://autosdemo.localhost:3000</code>
          <br />
          <code>http://motorsur.localhost:3000</code>
        </p>
      </div>
    </main>
  );
}