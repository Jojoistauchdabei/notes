/* Browser entry for the official Matrix SDK. Build output is generated under
 * dist/js/vendor/iserv-matrix and loaded only when encrypted messaging is
 * needed. Rust crypto is initialized by js/iserv.js after the user session is
 * available, so access tokens never enter this static bundle. */
import * as MatrixSdk from 'matrix-js-sdk';
import * as MatrixAttachment from 'matrix-encrypt-attachment';

globalThis.FederwerkMatrixSdk = MatrixSdk;
globalThis.FederwerkMatrixAttachment = MatrixAttachment;
