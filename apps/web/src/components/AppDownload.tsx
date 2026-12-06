import { IconDownload } from './Icons';
import { Link } from './ui';

/* "Get the app": a glass button in the navbar that opens the install page (/install), where every
   platform is a card. The native builds are not published yet; the page says so. */
export function AppDownload() {
  return (
    <div className="appdl">
      <Link to="/install" className="appdl-btn" aria-label="Get the app">
        <span className="appdl-ico" aria-hidden="true">
          <IconDownload />
        </span>
        <span className="appdl-text">Get the app</span>
      </Link>
    </div>
  );
}
