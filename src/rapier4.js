import './style.css';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RapierPhysics} from 'three/addons/physics/RapierPhysics.js';
import {RapierHelper} from 'three/addons/helpers/RapierHelper.js';
import {VRButton} from 'three/addons/webxr/VRButton.js';
import {XRControllerModelFactory} from 'three/addons/webxr/XRControllerModelFactory.js';

const THROW_MULTIPLIER = 3;
const MAX_THROW_SPEED = 10;
const GRAB_DISTANCE = 6;
const TELEPORT_DISTANCE = 15;

let scene, camera, renderer, controls;
let physics, physicsHelper;
let controller1, controller2;
let controllerGrip1, controllerGrip2;
let baseReferenceSpace;
let marker;
let lastTime;

const raycaster = new THREE.Raycaster();
const group = new THREE.Group();
const teleportgroup = new THREE.Group();

init();

async function init() {
  // Scene and camera
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x202028);
  scene.add(group);
  scene.add(teleportgroup);

  const aspect = window.innerWidth / window.innerHeight;
  camera = new THREE.PerspectiveCamera(60, aspect, 0.1, 100);
  camera.position.set(5, 4, 8);

  // Renderer
  renderer = new THREE.WebGLRenderer({antialias: true});
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.shadowMap.enabled = true;
  document.body.appendChild(renderer.domElement);

  // Desktop controls
  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 1, 0);
  controls.update();

  // Lights
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.5));
  const light = new THREE.DirectionalLight(0xffffff, 3);
  light.position.set(5, 10, 7);
  light.castShadow = true;
  scene.add(light);

  // Initialize Rapier physics
  physics = await RapierPhysics();

  // Static floor inside teleportgroup
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(10, 0.2, 10),
    new THREE.MeshStandardMaterial({color: 0x808080}),
  );
  floor.position.y = -0.1;
  floor.receiveShadow = true;
  teleportgroup.add(floor);
  physics.addMesh(floor, 0);

  // Teleport marker ring
  marker = new THREE.Mesh(
    new THREE.RingGeometry(0.2, 0.3, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x00ff88,
      side: THREE.DoubleSide,
    }),
  );
  marker.visible = false;
  scene.add(marker);

  // Dynamic boxes
  for (let i = 0; i < 10; i++) {
    addBox(
      new THREE.Vector3(
        (Math.random() - 0.5) * 3,
        2 + i * 0.6,
        (Math.random() - 0.5) * 3 - 2,
      ),
    );
  }

  // Dynamic bouncy ball
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.35, 32, 16),
    new THREE.MeshStandardMaterial({color: 0xffaa00}),
  );
  ball.position.set(1.5, 4, -2);
  ball.castShadow = true;
  ball.userData.mass = 1;
  ball.userData.restitution = 0.8;
  group.add(ball);
  physics.addMesh(ball, ball.userData.mass, ball.userData.restitution);

  // Physics wireframe helper
  physicsHelper = new RapierHelper(physics.world);
  scene.add(physicsHelper);

  initVR();

  window.addEventListener('resize', onWindowResize);
  renderer.setAnimationLoop(animate);
}

function addBox(position) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.5, 0.5),
    new THREE.MeshStandardMaterial({
      color: Math.floor(Math.random() * 0xffffff),
    }),
  );
  mesh.position.copy(position);
  mesh.castShadow = true;
  mesh.userData.mass = 1;
  mesh.userData.restitution = 0.2;
  group.add(mesh);
  physics.addMesh(mesh, mesh.userData.mass, mesh.userData.restitution);
}

function initVR() {
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');
  document.body.appendChild(VRButton.createButton(renderer));

  renderer.xr.addEventListener('sessionstart', () => {
    baseReferenceSpace = renderer.xr.getReferenceSpace();
    resetVelocity(controller1);
    resetVelocity(controller2);
    lastTime = undefined;
  });

  renderer.xr.addEventListener('sessionend', () => {
    resetVelocity(controller1);
    resetVelocity(controller2);
    lastTime = undefined;
    releaseObject(controller1, false);
    releaseObject(controller2, false);
    marker.visible = false;
  });

  const controllerModelFactory = new XRControllerModelFactory();

  controller1 = setupController(0, controllerModelFactory);
  controller2 = setupController(1, controllerModelFactory);
}

function setupController(index, factory) {
  const controller = renderer.xr.getController(index);
  controller.addEventListener('selectstart', onSelectStart);
  controller.addEventListener('selectend', onSelectEnd);
  controller.addEventListener('squeezestart', onSqueezeStart);
  controller.addEventListener('squeezeend', onSqueezeEnd);
  controller.addEventListener('disconnected', () => {
    resetVelocity(controller);
    releaseObject(controller, false);
  });

  // Pointer line
  const lineGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -1),
  ]);
  const line = new THREE.Line(lineGeo);
  line.name = 'line';
  line.scale.z = 5;
  controller.add(line);
  scene.add(controller);

  // Controller 3D model
  const grip = renderer.xr.getControllerGrip(index);
  grip.add(factory.createControllerModel(grip));
  scene.add(grip);

  if (index === 0) controllerGrip1 = grip;
  if (index === 1) controllerGrip2 = grip;

  return controller;
}

function onSelectStart(event) {
  const controller = event.target;
  const hovered = controller.userData.hovered;

  if (hovered) {
    // Grab physics object
    clearHighlight(controller);
    hovered.material.emissive.b = 1;
    physics.removeMesh(hovered);
    controller.attach(hovered);
    controller.userData.selected = hovered;
  } else if (controller.userData.teleportPoint) {
    // Start teleport aim on floor
    controller.userData.isTeleporting = true;
  }
}

function onSelectEnd(event) {
  const controller = event.target;

  if (controller.userData.selected) {
    releaseObject(controller, true);
  } else if (controller.userData.isTeleporting) {
    if (controller.userData.teleportPoint) {
      teleportTo(controller.userData.teleportPoint);
    }
    controller.userData.isTeleporting = false;
  }
}

function onSqueezeStart(event) {
  const controller = event.target;
  if (controller.userData.teleportPoint) {
    controller.userData.isTeleporting = true;
  }
}

function onSqueezeEnd(event) {
  const controller = event.target;
  if (controller.userData.isTeleporting) {
    if (controller.userData.teleportPoint) {
      teleportTo(controller.userData.teleportPoint);
    }
    controller.userData.isTeleporting = false;
  }
}

function releaseObject(controller, shouldThrow) {
  const object = controller.userData.selected;
  if (!object) return;

  object.material.emissive.b = 0;
  group.attach(object);
  physics.addMesh(object, object.userData.mass, object.userData.restitution);

  if (shouldThrow && controller.userData.velocity) {
    const throwVelocity = controller.userData.velocity
      .clone()
      .multiplyScalar(THROW_MULTIPLIER)
      .clampLength(0, MAX_THROW_SPEED);
    physics.setMeshVelocity(object, throwVelocity);
  }

  controller.userData.selected = undefined;
}

function teleportTo(point) {
  if (!baseReferenceSpace) return;

  const offsetPosition = {
    x: -point.x,
    y: -point.y,
    z: -point.z,
    w: 1,
  };
  const offsetRotation = new THREE.Quaternion();
  const transform = new XRRigidTransform(offsetPosition, offsetRotation);
  const teleportSpaceOffset =
    baseReferenceSpace.getOffsetReferenceSpace(transform);

  renderer.xr.setReferenceSpace(teleportSpaceOffset);

  // Reset controller velocity after teleporting
  resetVelocity(controller1);
  resetVelocity(controller2);
}

function clearHighlight(controller) {
  const prev = controller.userData.hovered;
  if (prev && prev.material && prev.material.emissive) {
    prev.material.emissive.r = 0;
  }
  controller.userData.hovered = null;
}

function updateControllerInteraction(controller) {
  const line = controller.getObjectByName('line');
  clearHighlight(controller);
  controller.userData.teleportPoint = null;

  if (controller.userData.selected) {
    line.scale.z = 1;
    return;
  }

  // 1. Check grabbable physics objects
  raycaster.far = GRAB_DISTANCE;
  raycaster.setFromXRController(controller);
  const grabHits = raycaster.intersectObjects(group.children, false);

  if (grabHits.length > 0) {
    const object = grabHits[0].object;
    object.material.emissive.r = 1;
    controller.userData.hovered = object;
    line.scale.z = grabHits[0].distance;
    return;
  }

  // 2. Check allowed teleport floor
  raycaster.far = TELEPORT_DISTANCE;
  raycaster.setFromXRController(controller);
  const floorHits = raycaster.intersectObjects(teleportgroup.children, true);

  if (floorHits.length > 0) {
    controller.userData.teleportPoint = floorHits[0].point.clone();
    line.scale.z = floorHits[0].distance;
  } else {
    line.scale.z = 5;
  }
}

function resetVelocity(controller) {
  if (!controller) return;
  delete controller.userData.prevPos;
  controller.userData.velocity?.set(0, 0, 0);
}

function updateControllerVelocity(controller, deltaSeconds) {
  if (!controller.visible) {
    resetVelocity(controller);
    return;
  }

  const position = controller.getWorldPosition(new THREE.Vector3());
  const data = controller.userData;

  if (!data.velocity) data.velocity = new THREE.Vector3();

  if (data.prevPos && deltaSeconds > 0 && deltaSeconds < 0.15) {
    data.velocity.copy(position).sub(data.prevPos).divideScalar(deltaSeconds);
  } else {
    data.velocity.set(0, 0, 0);
  }

  data.prevPos = position;
}

function animate(time) {
  physicsHelper.update();

  const deltaSeconds = lastTime === undefined ? 0 : (time - lastTime) / 1000;
  lastTime = time;

  if (renderer.xr.isPresenting) {
    updateControllerVelocity(controller1, deltaSeconds);
    updateControllerVelocity(controller2, deltaSeconds);
    updateControllerInteraction(controller1);
    updateControllerInteraction(controller2);

    // Show marker only on valid floor surface
    const point =
      controller2.userData.teleportPoint || controller1.userData.teleportPoint;
    if (point) {
      marker.position.set(point.x, point.y + 0.02, point.z);
      marker.visible = true;
    } else {
      marker.visible = false;
    }
  } else {
    marker.visible = false;
    controls.update();
  }

  renderer.render(scene, camera);
}

function onWindowResize() {
  if (renderer.xr.isPresenting) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}
