import React, { useState } from 'react';
import { Modal, Button, Alert, Spinner } from 'react-bootstrap';
import { PluginClient } from '@remixproject/plugin';
import isElectron from 'is-electron';
import { parseEnsRegistrationError } from '../../utils/ens-utils';
import { getEnsEndpoint, ensSepolia } from '@remix-endpoints-helper';

interface EnsRegistrationModalProps {
  show: boolean;
  onHide: () => void;
  domain: string;
  contentHash: string;
  onSuccess: (result: { txHash: string; domain: string; owner: string }) => void | Promise<void>;
  onRegistrationStateChange?: (isRegistering: boolean) => void;
  plugin: PluginClient;
}

const EnsRegistrationModal: React.FC<EnsRegistrationModalProps> = ({
  show,
  onHide,
  domain,
  contentHash,
  onSuccess,
  onRegistrationStateChange,
  plugin,
}) => {
  const [isRegistering, setIsRegistering] = useState(false);
  const [error, setError] = useState('');
  const [noWallet, setNoWallet] = useState(false);

  const handleRegister = async () => {
    setError('');
    setNoWallet(false);
    setIsRegistering(true);
    onRegistrationStateChange?.(true);

    try {
      let ownerAddress: string;
      let provider: any;

      try {
        const currentEnv = await (plugin as any).call('blockchain', 'getProviderObject')
        const [account] = await currentEnv.provider.request({ method: 'eth_requestAccounts' })

        if (!account || currentEnv?.name?.startsWith('vm-')) {
          setNoWallet(true);
          return;
        }

        ownerAddress = account;
        provider = currentEnv.provider;
      } catch (e: any) {
        setError(parseEnsRegistrationError(e));
        return;
      }

      const authToken = typeof localStorage !== 'undefined'
        ? localStorage.getItem('remix_access_token')
        : null;

      const register = (proof?: { signature: string; expiry: number }) => fetch(`${getEnsEndpoint('ensService')}/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          label: domain.split('.')[0].toLowerCase(),
          parentName: domain.split('.').slice(1).join('.').toLowerCase(),
          owner: ownerAddress,
          contentHash,
          ...proof,
        }),
      });

      let response = await register();
      let data = await response.json();
      // Updating an existing name: the server asks the current owner to sign its exact message
      if (response.status === 403 && data.code === 'owner_signature_required') {
        const signature = await provider.request({ method: 'personal_sign', params: [data.message, ownerAddress]});
        response = await register({ signature, expiry: data.expiry });
        data = await response.json();
      }
      if (!response.ok) {
        throw { message: data.error, details: data.details };
      }
      if (data.domain?.toLowerCase() !== domain.toLowerCase()) {
        throw new Error('The ENS service returned a different name. Please check the registration before retrying.');
      }

      await onSuccess({ txHash: data.txHash, domain: data.domain, owner: ownerAddress });
    } catch (e: any) {
      setError(parseEnsRegistrationError(e));
    } finally {
      setIsRegistering(false);
      onRegistrationStateChange?.(false);
    }
  };

  const handleClose = () => {
    if (!isRegistering) {
      setError('');
      setNoWallet(false);
      onHide();
    }
  };

  return (
    <Modal show={show} onHide={handleClose} centered backdrop={isRegistering ? 'static' : true}>
      <Modal.Header closeButton={!isRegistering}>
        <Modal.Title className="d-flex align-items-center" style={{ fontSize: '1.1rem' }}>
          <i className="fas fa-link me-2"></i>
          Register ENS Name
        </Modal.Title>
      </Modal.Header>

      <Modal.Body style={{ fontSize: '0.95rem' }}>
        {ensSepolia && <Alert variant="info">Sepolia name. Open your DApp using the IPFS link.</Alert>}
        {/* Domain name display */}
        <div className="text-center mb-3 py-2 bg-light border rounded">
          <code className="fw-bold" style={{ fontSize: '1.05rem' }}>
            {domain}
          </code>
        </div>

        {/* Info section */}
        <div className="mb-3 p-3 border rounded" style={{ backgroundColor: 'var(--secondary)', color: 'var(--text)' }}>
          <div className="fw-bold mb-2" style={{ fontSize: '1rem' }}>
            <i className="fas fa-info-circle me-1"></i> Before you register:
          </div>
          <ul className="mb-0 ps-3" style={{ lineHeight: '2' }}>
            <li>
              The subdomain owner will be your <strong>browser wallet</strong> address
              (MetaMask, Coinbase Wallet, etc.)
            </li>
            <li>
              Use the same owner address when updating an existing registration.
            </li>
            <li>
              Gas is <strong>sponsored by Remix</strong> — no cost to you.
            </li>
          </ul>
        </div>

        {/* Overwrite warning — always visible, emphasized */}
        <Alert variant="warning" className="mb-3 d-flex align-items-start">
          <i className="fas fa-exclamation-triangle me-2 mt-1"></i>
          <div>
            If you already own this name, the previous content hash will be{' '}
            <strong>replaced</strong>. Keep the previous CID to restore it later.
          </div>
        </Alert>

        {/* No wallet error */}
        {noWallet && (
          <Alert variant="danger" className="mb-3">
            <i className="fas fa-exclamation-triangle me-2"></i>
            <strong>No Browser Wallet Detected</strong>
            <div className="mt-1">
              {isElectron()
                ? 'Please select "Browser Wallet" from the Environment dropdown in the Deploy & Run tab and ensure your wallet is connected.'
                : 'ENS registration requires a browser wallet extension such as MetaMask or Coinbase Wallet.'}
            </div>
          </Alert>
        )}

        {/* Registration error */}
        {error && (
          <Alert variant="danger" className="mb-3">
            <i className="fas fa-times-circle me-2"></i>
            <strong>Registration Failed</strong>
            <div className="mt-1">{error}</div>
          </Alert>
        )}

        {/* Registering state */}
        {isRegistering && (
          <div className="text-center py-2 text-muted">
            <Spinner animation="border" size="sm" className="me-2" />
            Registering ENS name...
          </div>
        )}
      </Modal.Body>

      <Modal.Footer>
        <Button variant="secondary" onClick={handleClose} disabled={isRegistering}>
          Cancel
        </Button>
        <Button variant="primary" onClick={handleRegister} disabled={isRegistering || noWallet}>
          {isRegistering ? (
            <>
              <Spinner as="span" animation="border" size="sm" className="me-1" />
              Registering...
            </>
          ) : (
            'Register'
          )}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default EnsRegistrationModal;
